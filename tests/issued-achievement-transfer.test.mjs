import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {copyIssuedAchievements} from '../src/scene/issued-achievement-transfer.mjs';
import {container, field, fields, one, replace} from '../src/scene/wire.mjs';
import {issuedOrdinary, makeIssuedAchievementFixture, writeIssuedFixture} from './fixtures/issued-achievement-transfer.mjs';

const registered = root => one(one(root, 25), 3);
const editDomain = (root, transform) => replace(root, 25, 2, replace(one(root, 25), 3, 2, transform(registered(root))));
const rawExcept = (bytes, tag) => fields(bytes).filter(row => row.id !== tag).map(row => row.raw);
const ordinary = bytes => fields(bytes).filter(row => row.id === 4);

function namedOrdinary(serial, name) {
  const record = one(issuedOrdinary(serial), 4);
  return field(4, 2, replace(record, 2, 2, Buffer.from(name)));
}

function fixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'issued-achievement-transfer-')));
  t.after(() => {
    assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, {recursive: true, force: true});
  });
  const setup = makeIssuedAchievementFixture(directory);
  return {...setup, derivative(name, source, transform) {
    return writeIssuedFixture(directory, name, transform(container(source.bytes)));
  }};
}

function suffixedWitness(t, precedingDefaults = ['默认成就', '默认成就_1', '默认成就_2']) {
  const {args, before, after, workspace, derivative} = fixture(t);
  const defaults = precedingDefaults.map((name, index) => namedOrdinary(3 + index, name));
  const extend = (root, addition) => editDomain(root, domain => Buffer.concat(fields(domain)
    .filter(row => row.id !== 4 || one(row.data, 1, 0) !== 7n)
    .flatMap(row => row.id === 5 ? [...defaults, ...(addition ? [addition] : []), row.raw] : [row.raw])));
  const prior = derivative('suffixed-before', before, root => extend(root));
  const next = (label, name) => derivative(label, after, root => extend(root, namedOrdinary(7, name)));
  const request = witness => ({...args, mapPath: prior.mapPath, sourceSha256: prior.sha256,
    witnessBefore: {mapPath: prior.mapPath, sha256: prior.sha256},
    witnessAfter: {mapPath: witness.mapPath, sha256: witness.sha256}});
  return {prior, next, request, workspace, derivative};
}

test('copies the witnessed unique suffixed default after preceding default names are in use', t => {
  const {prior, next, request, workspace} = suffixedWitness(t);
  const witness = next('suffixed-after', '默认成就_3');
  const result = copyIssuedAchievements(request(witness), workspace);
  assert.deepEqual(result.copied.map(record => record.serial), [7]);
  assert.equal(result.configuration.ordinary.at(-1).name, '默认成就_3');
  const readback = container(fs.readFileSync(result.mapPath));
  assert.deepEqual(registered(readback), registered(container(witness.bytes)));
  assert.deepEqual(rawExcept(readback, 25), rawExcept(container(prior.bytes), 25));
});

test('rejects custom, duplicate and unobserved default suffixes and a new target name collision', t => {
  const {prior, next, request, workspace, derivative} = suffixedWitness(t);
  for (const [index, name] of ['港口试验', '默认成就_2', '默认成就_4', '默认成就_03', '默认成就_3\n'].entries()) {
    const witness = next(`invalid-default-name-${index}`, name);
    assert.throws(() => copyIssuedAchievements(request(witness), workspace), {code: 'ISSUED_ACHIEVEMENT_WITNESS_UNSUPPORTED'});
  }
  const witness = next('target-collision-witness', '默认成就_3');
  const target = derivative('target-name-collision', prior, root => editDomain(root, domain => Buffer.concat(
    fields(domain).flatMap(row => row.id === 5 ? [namedOrdinary(9, '默认成就_3'), row.raw] : [row.raw]))));
  assert.throws(() => copyIssuedAchievements({...request(witness), mapPath: target.mapPath, sourceSha256: target.sha256}, workspace),
    {code: 'ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED'});
  assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false);
});

test('rejects filling a default suffix gap below a higher occupied suffix', t => {
  const {next, request, workspace} = suffixedWitness(t, ['默认成就', '默认成就_1', '默认成就_4']);
  const witness = next('default-name-gap', '默认成就_2');
  assert.throws(() => copyIssuedAchievements(request(witness), workspace), {code: 'ISSUED_ACHIEVEMENT_WITNESS_UNSUPPORTED'});
  assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false);
});

test('copies the witnessed raw ordinal only and handles same-input and already-present replay', t => {
  const {args, before, after, workspace} = fixture(t);
  const result = copyIssuedAchievements(args, workspace);
  assert.deepEqual(result.copied.map(row => row.serial), [7]);
  assert.deepEqual(result.identical, []);
  assert.deepEqual(result.configuration.ordinary.map(row => row.serial), [2, 7]);
  assert.equal(result.verification.officialImport, 'unknown');
  const readback = container(fs.readFileSync(result.mapPath));
  assert.deepEqual(registered(readback), registered(container(after.bytes)));
  assert.deepEqual(rawExcept(readback, 25), rawExcept(container(before.bytes), 25));
  assert.equal(copyIssuedAchievements(args, workspace).mapPath, result.mapPath);
  const replay = copyIssuedAchievements({...args, mapPath: result.mapPath, sourceSha256: result.outputSha256,
    outputName: 'already-present-copy'}, workspace);
  assert.deepEqual(replay.identical.map(row => row.serial), [7]);
  assert.deepEqual(replay.copied, []);
  assert.equal(replay.outputSha256, result.outputSha256);
  assert.notEqual(replay.mapPath, result.mapPath);
  assert.deepEqual(fs.readFileSync(before.mapPath), before.bytes);
  assert.deepEqual(fs.readFileSync(after.mapPath), after.bytes);
});

test('rejects an equal existing output that is the witness, target or their hard link', t => {
  const {args, before, after, workspace} = fixture(t);
  const folder = path.join(workspace, 'scenes', 'saves');
  fs.mkdirSync(folder, {recursive: true});
  const equalOutput = path.join(folder, 'same-after.gil');
  fs.copyFileSync(after.mapPath, equalOutput, fs.constants.COPYFILE_EXCL);
  const afterTarget = {...args, mapPath: after.mapPath, sourceSha256: after.sha256, outputName: 'same-after'};
  const original = fs.statSync(equalOutput, {bigint: true});
  assert.throws(() => copyIssuedAchievements({...afterTarget, witnessAfter: {mapPath: equalOutput, sha256: after.sha256}}, workspace),
    {code: 'ISSUED_ACHIEVEMENT_OUTPUT_CONFLICT'});
  assert.throws(() => copyIssuedAchievements({...afterTarget, mapPath: equalOutput}, workspace),
    {code: 'ISSUED_ACHIEVEMENT_OUTPUT_CONFLICT'});
  const hardLink = path.join(folder, 'linked-after.gil');
  fs.linkSync(after.mapPath, hardLink);
  assert.throws(() => copyIssuedAchievements({...afterTarget, outputName: 'linked-after'}, workspace),
    {code: 'ISSUED_ACHIEVEMENT_OUTPUT_CONFLICT'});
  const retained = fs.statSync(equalOutput, {bigint: true});
  assert.deepEqual([retained.dev, retained.ino, retained.mtimeNs], [original.dev, original.ino, original.mtimeNs]);
  assert.deepEqual(fs.readFileSync(equalOutput), after.bytes);
  assert.deepEqual(fs.readFileSync(hardLink), after.bytes);
  assert.deepEqual(fs.readFileSync(before.mapPath), before.bytes);
  assert.deepEqual(fs.readFileSync(after.mapPath), after.bytes);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['linked-after.gil', 'same-after.gil']);
});

test('preserves independent target envelope bytes and unselected ordinary records', t => {
  const {args, before, workspace, derivative} = fixture(t);
  const target = derivative('target-extras', before, root => {
    const peripheral = replace(one(root, 25), 2, 2, field(15, 2, Buffer.from('different opaque peripheral')));
    const withUnrelatedData = Buffer.concat([replace(root, 25, 2, peripheral), field(510, 2, Buffer.from('opaque'))]);
    return editDomain(withUnrelatedData, domain => Buffer.concat([domain, issuedOrdinary(15, field(321, 0, 11))]));
  });
  const result = copyIssuedAchievements({...args, mapPath: target.mapPath, sourceSha256: target.sha256}, workspace);
  const readback = container(fs.readFileSync(result.mapPath));
  const targetRoot = container(target.bytes);
  assert.deepEqual(rawExcept(readback, 25), rawExcept(targetRoot, 25));
  assert.deepEqual(rawExcept(one(readback, 25), 3), rawExcept(one(targetRoot, 25), 3));
  assert.deepEqual(ordinary(registered(readback)).at(-1).raw, ordinary(registered(targetRoot)).at(-1).raw);
});

test('rejects witnesses with unrelated changes, multiple additions, nondefault record, or unsupported f46 delta', t => {
  const {args, after, workspace, derivative} = fixture(t);
  const variants = [
    root => Buffer.concat([root, field(99, 0, 1)]),
    root => editDomain(root, domain => Buffer.concat([domain, issuedOrdinary(8)])),
    root => editDomain(root, domain => Buffer.concat(fields(domain).map(row => row.id === 4 && one(row.data, 1, 0) === 7n
      ? issuedOrdinary(7, field(77, 0, 1)) : row.raw))),
    root => replace(root, 46, 2, Buffer.concat(fields(one(root, 46)).reverse().map(row => row.raw))),
    root => replace(root, 46, 2, Buffer.from([0x0b])),
    root => Buffer.concat([Buffer.concat(rawExcept(root, 25)), fields(root).find(row => row.id === 25).raw]),
  ];
  for (const [index, transform] of variants.entries()) {
    const {mapPath, sha256} = derivative(`invalid-witness-${index}`, after, transform);
    assert.throws(() => copyIssuedAchievements({...args, witnessAfter: {mapPath, sha256}}, workspace), {code: 'ISSUED_ACHIEVEMENT_WITNESS_UNSUPPORTED'});
  }
  assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false);
});

test('rejects stale claims, different level, wrong version, unknown serials, missing domain, and ordinal collision', t => {
  const {args, before, after, workspace, derivative} = fixture(t);
  const rejectTarget = (name, source, transform, code) => {
    const target = derivative(name, source, transform);
    assert.throws(() => copyIssuedAchievements({...args, mapPath: target.mapPath, sourceSha256: target.sha256}, workspace), {code});
  };
  assert.throws(() => copyIssuedAchievements({...args, sourceSha256: '0'.repeat(64)}, workspace), {code: 'ISSUED_ACHIEVEMENT_HASH_MISMATCH'});
  assert.throws(() => copyIssuedAchievements({...args, witnessAfter: {...args.witnessAfter, sha256: '0'.repeat(64)}}, workspace),
    {code: 'ISSUED_ACHIEVEMENT_HASH_MISMATCH'});
  assert.throws(() => copyIssuedAchievements({...args, serials: [11]}, workspace), {code: 'ISSUED_ACHIEVEMENT_UNPROVEN_SERIAL'});
  assert.throws(() => copyIssuedAchievements({...args, serials: [7, 7]}, workspace), {code: 'INVALID_ISSUED_ACHIEVEMENT_TRANSFER'});
  rejectTarget('different-level', before, root => replace(root, 1, 0, 1073742892), 'ISSUED_ACHIEVEMENT_IDENTITY_MISMATCH');
  rejectTarget('different-version', before, root => replace(root, 29, 2, field(1, 2, Buffer.from('CNRELWin7.1.0'))), 'ISSUED_ACHIEVEMENT_VERSION_UNSUPPORTED');
  rejectTarget('missing-domain', before, root => Buffer.concat(rawExcept(root, 25)), 'ISSUED_ACHIEVEMENT_DOMAIN_UNSUPPORTED');
  rejectTarget('empty-ordinary', before, root => editDomain(root, domain => Buffer.concat(rawExcept(domain, 4))), 'ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED');
  rejectTarget('unseen-registration', before, root => replace(root, 21, 2, field(1, 2, Buffer.from([24, 95, 92]))), 'ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED');
  rejectTarget('changed-opaque-setting', before, root => editDomain(root, domain => Buffer.concat([domain, field(77, 0, 1)])), 'ISSUED_ACHIEVEMENT_TARGET_UNSUPPORTED');
  rejectTarget('repeated-native-serial', before, root => editDomain(root, domain => Buffer.concat([domain, issuedOrdinary(2)])), 'ACHIEVEMENT_LAYOUT_UNSUPPORTED');
  rejectTarget('changed-ordinal', after, root => editDomain(root, domain => Buffer.concat(fields(domain).map(row => row.id === 4 && one(row.data, 1, 0) === 7n
    ? issuedOrdinary(7, field(4, 2, Buffer.from('different'))) : row.raw))), 'ISSUED_ACHIEVEMENT_SERIAL_CONFLICT');
});
