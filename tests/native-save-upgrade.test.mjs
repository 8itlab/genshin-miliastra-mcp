import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {nativeSaveUpgradeFixture, defaultUpgradeMembers} from './fixtures/native-save-upgrade.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function setup(t, previousOptions, candidateOptions) {
  const {compareNativeSaveUpgrade} = await import('../src/scene/native-save-upgrade.mjs');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-native-upgrade-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const snapshot = (label, opts) => {
    const bytes = nativeSaveUpgradeFixture(opts), mapPath = path.join(workspace, `${label}.gil`);
    fs.writeFileSync(mapPath, bytes);
    return {mapPath, sourceSha256: sha(bytes)};
  };
  const args = {previous: snapshot('previous', previousOptions), candidate: snapshot('candidate', candidateOptions), levelIdentity: '1073742001'};
  return {args, call(override = {}) {
    const result = compareNativeSaveUpgrade({...args, ...override});
    assert.deepEqual(fs.readdirSync(workspace).sort(), ['candidate.gil', 'previous.gil']);
    assert.equal(sha(fs.readFileSync(args.previous.mapPath)), args.previous.sourceSha256);
    assert.equal(sha(fs.readFileSync(args.candidate.mapPath)), args.candidate.sourceSha256);
    return result;
  }};
}

test('native save upgrade distinguishes shrink, growth, switches and scoped wire equality', async t => {
  for (const [from, to, status, code] of [
    [{outerLength: 2}, {outerLength: 1}, 'documented_risk', 'LENGTH_SHORTENED'],
    [{outerLength: 1}, {outerLength: 2}, 'unknown', 'LENGTH_INCREASED'],
    [{templateEnabled: false}, {}, 'unknown', 'TEMPLATE_ENABLED_CHANGED'],
    [{}, {renameTemplate: true}, 'unknown', 'TEMPLATE_NAME_CHANGED'],
    [{}, {rootPayload: true}, 'unchanged', null],
    [{boundTemplate: false}, {boundTemplate: false, rootPayload: true}, 'unchanged', null],
  ]) {
    const {call} = await setup(t, from, to);
    const result = call();
    assert.equal(result.status, status);
    if (code) assert.ok(result.findings.some(finding => finding.code === code));
    assert.equal(result.verification.persistence, 'unknown');
  }
});

test('native save upgrade preserves uncertainty around unknown and renamed identities', async t => {
  for (const [from, to] of [
    [{}, {multiSlot: true}], [{}, {explicitOff: true}],
    [{opaqueTemplate: true, readableTemplate: false}, {opaqueTemplate: true, readableTemplate: false}],
    [{}, {members: [{id: 2, name: 'value'}]}], [{}, {members: [{id: 1, name: 'other'}]}],
  ]) assert.equal((await setup(t, from, to)).call().status, 'unknown');
});

test('native save upgrade distinguishes an additive slot binding, deletion, type change and opaque drift', async t => {
  const retained = defaultUpgradeMembers[0], appended = {id: 2, name: 'added'};
  for (const [from, to, status, code] of [
    [{boundTemplate: false}, {}, 'documented_additive', 'SLOT_STRUCTURE_ADDED'],
    [{boundTemplate: false, noStructure: true}, {}, 'unknown', 'SLOT_STRUCTURE_ADDED'],
    [{members: [retained, appended]}, {}, 'documented_risk', 'MEMBER_REMOVED'],
    [{}, {members: [{...retained, type: 4}]}, 'documented_risk', 'MEMBER_TYPE_CHANGED'],
    [{}, {readableTemplate: false}, 'documented_risk', 'TEMPLATE_REMOVED'],
    [{}, {boundTemplate: false}, 'documented_risk', 'SLOT_BINDING_REMOVED'],
    [{}, {members: [retained, appended], drift: true}, 'unknown', 'STRUCTURE_WIRE_CHANGED'],
    [{}, {members: [{...retained, extra: true}, appended]}, 'unknown', 'MEMBER_WIRE_CHANGED'],
  ]) {
    const {call} = await setup(t, from, to);
    const result = call();
    assert.equal(result.status, status);
    assert.ok(result.findings.some(finding => finding.code === code), JSON.stringify(result.findings));
  }
});

test('native save upgrade distinguishes added member declarations from unverified role upgrades', async t => {
  const [retained] = defaultUpgradeMembers;
  const appended = {id: 2, name: 'added'};
  const plain = (await setup(t, {}, {members: [retained, appended]})).call();
  assert.equal(plain.status, 'unknown');
  assert.equal(plain.findings.find(finding => finding.code === 'MEMBER_ADDED')?.status, 'documented_additive');
  assert.equal(plain.findings.find(finding => finding.code === 'MEMBER_ROLE_UPGRADE_UNVERIFIED')?.status, 'unknown');
  const drift = (await setup(t, {}, {members: [{...retained, extra: true}, appended]})).call();
  assert.equal(drift.findings.find(finding => finding.code === 'MEMBER_ADDED')?.status, 'unknown');
  const unbound = (await setup(t, {boundTemplate: false, members: [retained, appended]}, {boundTemplate: false})).call();
  assert.equal(unbound.status, 'unknown');
  assert.deepEqual(unbound.findings.map(finding => finding.code), ['UNBOUND_STRUCTURE_WIRE_CHANGED']);
});

test('native save upgrade refuses stale snapshots and different embedded levels', async t => {
  const {args, call} = await setup(t, {}, {mapId: 1073742004});
  assert.throws(() => call(), {code: 'NATIVE_SAVE_UPGRADE_LEVEL_MISMATCH'});
  assert.throws(() => call({candidate: {...args.candidate, sourceSha256: '0'.repeat(64)}}), {code: 'NATIVE_SAVE_UPGRADE_SOURCE_CHANGED'});
});
