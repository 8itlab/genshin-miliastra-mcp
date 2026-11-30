import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {applyAchievements, inspectAchievements} from '../src/scene/achievements.mjs';
import {container, field, fields, one, replace, wrap} from '../src/scene/wire.mjs';

const sample = name => fileURLToPath(new URL(`../knowledge/samples/gil/${name}.gil`, import.meta.url));
const editorSample = fileURLToPath(new URL('./fixtures/editor-2026-10-13-camera.gil', import.meta.url));
const editorSample72 = fileURLToPath(new URL('./fixtures/editor-2026-11-18-terrain-sample.gil', import.meta.url));
const signalSample = sample('mh3id60oxiqw_信号');
const signalSha = '6334e0fdcefd9dc321f9e046e5a5689b44dc1e8f10b70cb0fd918168886a443b';

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-achievements-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}

function modifyAchievementDomain(t, transform, source = editorSample) {
  const base = fs.readFileSync(source);
  const payload = container(base);
  const peripheral = one(payload, 25);
  const updated = replace(peripheral, 3, 2, transform(one(peripheral, 3)));
  const file = path.join(temporaryDirectory(t), 'modified.gil');
  fs.writeFileSync(file, wrap(base, replace(payload, 25, 2, updated)));
  return file;
}

test('reads the sample-backed ordinary achievement from the official signal GIL', () => {
  const result = inspectAchievements({mapPath: signalSample});
  assert.equal(result.sourceSha256, signalSha);
  assert.equal(result.levelIdentity, null);
  assert.equal(result.editorVersion, 'CNRELWin6.1.0');
  assert.deepEqual(result.configuration, {
    enabled: null,
    allowRoomSettlement: null,
    ordinary: [{serial: 2, name: '默认成就', rarity: 'gold', rarityCode: 1, threshold: 10, description: null}],
    ultimate: {name: '默认极致成就', serial: null, icon: null},
  });
  assert.equal(result.verification.scope, 'offline-gil');
  assert.equal(result.verification.status, 'sample-backed-fields');
  assert.deepEqual(result.verification.unknownFieldPaths, ['f25.f3.f2']);
});

test('reports an absent domain without inferring disabled settings from an official GIL', () => {
  const result = inspectAchievements({mapPath: sample('mh055pi9lit0_特效')});
  assert.equal(result.sourceSha256, '4be7e7b35e5e518c009a8696c315188a15ebccd6c2aeb946b83386fdff6086d4');
  assert.equal(result.configuration, null);
  assert.equal(result.verification.status, 'domain-absent');
});

test('reads the embedded level identifier and version from a 7.1 editor save', () => {
  const result = inspectAchievements({mapPath: editorSample});
  assert.equal(result.levelIdentity, '1073742446');
  assert.equal(result.editorVersion, 'CNRELWin7.1.0');
  assert.equal(result.configuration.ordinary[0].serial, 2);
});

test('rejects duplicate native serials instead of returning ambiguous bindings', t => {
  const file = modifyAchievementDomain(t, domain => Buffer.concat([domain, field(4, 2, one(domain, 4))]));
  assert.throws(() => inspectAchievements({mapPath: file}), {code: 'ACHIEVEMENT_LAYOUT_UNSUPPORTED'});
});

test('keeps unknown fields and rarity values unresolved', t => {
  const file = modifyAchievementDomain(t, domain => Buffer.concat([
    replace(domain, 4, 2, replace(one(domain, 4), 3, 0, 3)),
    field(99, 0, 7),
  ]));
  const result = inspectAchievements({mapPath: file});
  assert.equal(result.configuration.ordinary[0].rarity, null);
  assert.equal(result.configuration.ordinary[0].rarityCode, 3);
  assert.equal(result.configuration.allowRoomSettlement, null);
  assert.deepEqual(result.verification.unknownFieldPaths, ['f25.f3.f2', 'f25.f3.f99']);
});

test('reads omitted rarity as default gold only on the observed CN 7.2 ordinary layout', t => {
  const withoutRarity = (domain, extras = []) => {
    const ordinary = fields(one(domain, 4)).filter(part => part.id !== 3).map(part => part.raw);
    return replace(domain, 4, 2, Buffer.concat([...ordinary, ...extras]));
  };
  const current = modifyAchievementDomain(t, withoutRarity, editorSample72);
  const withDescription = modifyAchievementDomain(t, domain => withoutRarity(domain, [field(4, 2, Buffer.from('EXP desc'))]), editorSample72);
  const previous = modifyAchievementDomain(t, withoutRarity);
  const unknown = modifyAchievementDomain(t, domain => withoutRarity(domain, [field(77, 0, 1)]), editorSample72);
  const rarity = file => {
    const {rarity, rarityCode} = inspectAchievements({mapPath: file}).configuration.ordinary[0];
    return [rarity, rarityCode];
  };
  assert.deepEqual(rarity(current), ['gold', null]);
  assert.deepEqual(rarity(withDescription), ['gold', null]);
  assert.deepEqual(rarity(previous), [null, null]);
  assert.deepEqual(rarity(unknown), [null, null]);

  const result = applyAchievements(updateArgs(current), temporaryDirectory(t));
  assert.deepEqual(rarity(result.mapPath), ['gold', null]);
});

test('reads the independently witnessed CN 7.2 switches and preserves their bytes during ordinary updates', t => {
  const enabled = modifyAchievementDomain(t, domain => Buffer.concat([domain, field(5, 0, 1)]), editorSample72);
  const roomEnabled = modifyAchievementDomain(t, domain => Buffer.concat([domain, field(6, 0, 1)]), enabled);
  for (const [mapPath, total, room] of [[editorSample72, false, false], [enabled, true, false], [roomEnabled, true, true]]) {
    const {configuration, verification} = inspectAchievements({mapPath});
    assert.equal(configuration.enabled, total);
    assert.equal(configuration.allowRoomSettlement, room);
    assert.deepEqual(verification.unknownFieldPaths, ['f25.f3.f2']);
  }
  const before = inspectAchievements({mapPath: roomEnabled});
  assert.equal(before.verification.schemaVersion, 2);
  const applied = applyAchievements(updateArgs(roomEnabled), temporaryDirectory(t));
  const rawSettings = mapPath => fields(one(one(container(fs.readFileSync(mapPath)), 25), 3))
    .filter(part => [2, 5, 6].includes(part.id)).map(part => part.raw);
  assert.deepEqual(rawSettings(applied.mapPath), rawSettings(roomEnabled));
  assert.equal(applied.configuration.enabled, true);
  assert.equal(applied.configuration.allowRoomSettlement, true);
  assert.equal(applied.configuration.ordinary[0].threshold, 2);
});

test('keeps malformed switches and unconfirmed switch layouts unresolved', t => {
  const inspectDomain = (transform, source = editorSample72) =>
    inspectAchievements({mapPath: modifyAchievementDomain(t, transform, source)});
  const withFlags = (...flags) => domain => Buffer.concat([domain, ...flags]);
  for (const flag of [field(5, 0, 0), field(5, 0, 2), field(5, 2, Buffer.from('1'))]) {
    const {configuration, verification} = inspectDomain(withFlags(flag, field(6, 0, 1)));
    assert.equal(configuration.enabled, null);
    assert.equal(configuration.allowRoomSettlement, true);
    assert.deepEqual(verification.unknownFieldPaths, ['f25.f3.f2', 'f25.f3.f5']);
  }
  const duplicate = inspectDomain(withFlags(field(5, 0, 1), field(6, 0, 1), field(6, 0, 1)));
  assert.equal(duplicate.configuration.enabled, true);
  assert.equal(duplicate.configuration.allowRoomSettlement, null);
  assert.deepEqual(duplicate.verification.unknownFieldPaths, ['f25.f3.f2', 'f25.f3.f6']);

  const priorVersion = inspectDomain(withFlags(field(5, 0, 1), field(6, 0, 1)), editorSample);
  const unfamiliarLayout = inspectDomain(withFlags(field(5, 0, 1), field(6, 0, 1), field(99, 0, 1)));
  for (const {configuration, verification} of [priorVersion, unfamiliarLayout]) {
    assert.equal(configuration.enabled, null);
    assert.equal(configuration.allowRoomSettlement, null);
    assert.ok(verification.unknownFieldPaths.includes('f25.f3.f5'));
    assert.ok(verification.unknownFieldPaths.includes('f25.f3.f6'));
  }
});

function updateArgs(mapPath = editorSample, overrides = {}) {
  const state = inspectAchievements({mapPath});
  return {
    mapPath,
    testCopyConfirmed: true,
    mapping: {
      sourceSha256: state.sourceSha256,
      levelIdentity: state.levelIdentity,
      configVersion: 'probe-v1',
      serials: [{key: 'probe.first', serial: 2}],
    },
    definitions: [{key: 'probe.first', name: 'EXP 成就验证', threshold: 2}],
    ...overrides,
  };
}

test('updates and clears an existing CN 7.2 description while preserving opaque bytes', t => {
  const workspace = temporaryDirectory(t);
  const file = modifyAchievementDomain(t, domain => {
    const entry = Buffer.concat([one(domain, 4), field(77, 2, Buffer.from('opaque'))]);
    return Buffer.concat([replace(domain, 4, 2, entry), field(5, 0, 1), field(6, 0, 1)]);
  }, editorSample72);
  const args = updateArgs(file, {definitions: [{key: 'probe.first', description: 'EXP desc'}]});
  const original = fs.readFileSync(file);
  const result = applyAchievements(args, workspace);
  assert.deepEqual(result.changes, [{key: 'probe.first', serial: 2, fields: ['description']}]);
  assert.equal(inspectAchievements({mapPath: result.mapPath}).configuration.ordinary[0].description, 'EXP desc');
  assert.deepEqual(result.verification.unknownFieldPaths, ['f25.f3.f2', 'f25.f3.f4[0].f77']);
  const entry = one(one(one(container(fs.readFileSync(result.mapPath)), 25), 3), 4);
  const originalEntry = one(one(one(container(original), 25), 3), 4);
  assert.deepEqual(fields(entry).map(part => part.id), [1, 2, 3, 4, 6, 77]);
  assert.deepEqual(fields(entry).filter(part => part.id !== 4), fields(originalEntry));

  const next = {...args, mapPath: result.mapPath, mapping: result.mapping};
  assert.deepEqual(applyAchievements(next, workspace).changes, []);
  const cleared = applyAchievements({...next, definitions: [{key: 'probe.first', description: ''}]}, workspace);
  assert.equal(cleared.configuration.ordinary[0].description, null);
  assert.deepEqual(fs.readFileSync(cleared.mapPath), original);
  assert.deepEqual(fs.readFileSync(file), original);
});

test('rejects unsupported descriptions and ambiguous CN 7.2 description fields', t => {
  const workspace = temporaryDirectory(t);
  const args = (mapPath, description) => updateArgs(mapPath, {definitions: [{key: 'probe.first', description}]});
  assert.throws(() => applyAchievements(args(editorSample, 'unverified'), workspace), {code: 'ACHIEVEMENT_LAYOUT_UNSUPPORTED'});
  for (const description of ['😀'.repeat(11), '\uD800', 'has\u0000control']) {
    assert.throws(() => applyAchievements(args(editorSample72, description), workspace), {code: 'INVALID_ACHIEVEMENT_CONFIG'});
  }
  const ambiguous = modifyAchievementDomain(t, domain => replace(domain, 4, 2, Buffer.concat([
    one(domain, 4), field(4, 2, Buffer.from('first')), field(4, 2, Buffer.from('second')),
  ])), editorSample72);
  assert.throws(() => inspectAchievements({mapPath: ambiguous}), {code: 'ACHIEVEMENT_LAYOUT_UNSUPPORTED'});
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test('writes a verified copy of a real editor save and keeps the native serial across retries', t => {
  const workspace = temporaryDirectory(t);
  const original = fs.readFileSync(editorSample);
  const args = updateArgs();
  const result = applyAchievements(args, workspace);
  assert.notEqual(result.mapPath, editorSample);
  assert.equal(path.dirname(result.mapPath), path.join(fs.realpathSync(workspace), 'scenes', 'saves'));
  assert.deepEqual(result.mapping.serials, [{key: 'probe.first', serial: 2}]);
  assert.equal(result.mapping.configVersion, 'probe-v1');
  assert.equal(result.sourceSha256, '855599eaa07fda762d5ff34667f3a1de1f7308be6209bc5d125ce3ad36c64a5e');
  assert.deepEqual(result.configuration.ordinary[0], {
    serial: 2, name: 'EXP 成就验证', rarity: 'gold', rarityCode: 1, threshold: 2, description: null,
  });
  assert.deepEqual(result.changes, [{key: 'probe.first', serial: 2, fields: ['name', 'threshold']}]);
  assert.equal(result.verification.status, 'static-readback-verified');
  assert.equal(result.verification.runtime, 'unknown');
  const output = fs.readFileSync(result.mapPath);
  assert.deepEqual(fs.readFileSync(editorSample), original);
  assert.equal(inspectAchievements({mapPath: result.mapPath}).sourceSha256, result.outputSha256);
  assert.equal(applyAchievements(args, workspace).mapPath, result.mapPath);
  const repeated = applyAchievements({...args, mapPath: result.mapPath, mapping: result.mapping}, workspace);
  assert.deepEqual(repeated.changes, []);
  assert.equal(repeated.outputSha256, result.outputSha256);
  assert.deepEqual(fs.readFileSync(repeated.mapPath), output);
});

test('updates an existing CN 7.2 achievement and preserves the level and unrelated data', t => {
  const workspace = temporaryDirectory(t);
  const original = fs.readFileSync(editorSample72);
  const args = updateArgs(editorSample72);
  const first = applyAchievements(args, workspace);
  assert.equal(first.sourceSha256, 'c33a11a52a8cdc3878cf4ad89edfdfb6b1f2fd4a0ac502fda83308df9f3359b7');
  assert.equal(first.mapping.levelIdentity, '1073742706');
  assert.deepEqual(first.changes, [{key: 'probe.first', serial: 2, fields: ['name', 'threshold']}]);

  const result = applyAchievements({...args, mapPath: first.mapPath, mapping: first.mapping,
    definitions: [{key: 'probe.first', threshold: 5}]}, workspace);
  assert.deepEqual(result.changes, [{key: 'probe.first', serial: 2, fields: ['threshold']}]);
  const observed = inspectAchievements({mapPath: result.mapPath});
  assert.equal(observed.editorVersion, 'CNRELWin7.2.0');
  assert.equal(observed.levelIdentity, '1073742706');
  assert.deepEqual(observed.configuration, {
    enabled: false,
    allowRoomSettlement: false,
    ordinary: [{serial: 2, name: 'EXP 成就验证', rarity: 'gold', rarityCode: 1, threshold: 5, description: null}],
    ultimate: {name: '默认极致成就', serial: null, icon: null},
  });

  const output = fs.readFileSync(result.mapPath);
  const beforeRoot = container(original);
  const afterRoot = container(output);
  const beforePeripheral = one(beforeRoot, 25);
  const afterPeripheral = one(afterRoot, 25);
  const beforeDomain = one(beforePeripheral, 3);
  const afterDomain = one(afterPeripheral, 3);
  const rawWithout = (message, ...ids) => fields(message).filter(part => !ids.includes(part.id)).map(part => part.raw);
  assert.deepEqual(rawWithout(afterRoot, 25), rawWithout(beforeRoot, 25));
  assert.deepEqual(rawWithout(afterPeripheral, 3), rawWithout(beforePeripheral, 3));
  assert.deepEqual(rawWithout(afterDomain, 4), rawWithout(beforeDomain, 4));
  assert.deepEqual(rawWithout(one(afterDomain, 4), 2, 6), rawWithout(one(beforeDomain, 4), 2, 6));
  assert.deepEqual(fs.readFileSync(editorSample72), original);

  const repeated = applyAchievements({...args, mapPath: result.mapPath, mapping: result.mapping,
    definitions: [{key: 'probe.first', threshold: 5}]}, workspace);
  assert.deepEqual(repeated.changes, []);
  assert.equal(repeated.outputSha256, result.outputSha256);
});

test('refuses to allocate an ordinary achievement serial in an empty CN 7.2 domain', t => {
  const source = fs.readFileSync(editorSample72);
  const payload = container(source);
  const peripheral = one(payload, 25);
  const empty = Buffer.concat(fields(one(peripheral, 3)).filter(part => part.id !== 4).map(part => part.raw));
  const file = path.join(temporaryDirectory(t), 'empty.gil');
  fs.writeFileSync(file, wrap(source, replace(payload, 25, 2, replace(peripheral, 3, 2, empty))));
  assert.deepEqual(inspectAchievements({mapPath: file}).configuration.ordinary, []);
  const workspace = temporaryDirectory(t);
  assert.throws(() => applyAchievements(updateArgs(file), workspace), {code: 'ACHIEVEMENT_BINDING_REQUIRED'});
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test('updates more than one mapped record without touching opaque achievement or surrounding fields', t => {
  const second = Buffer.concat([replace(one(one(one(container(fs.readFileSync(editorSample)), 25), 3), 4), 1, 0, 3), field(77, 2, Buffer.from('opaque entry'))]);
  const input = modifyAchievementDomain(t, domain => Buffer.concat([domain, field(4, 2, second), field(64, 0, 19)]));
  const args = updateArgs(input);
  args.mapping.serials.push({key: 'probe.second', serial: 3});
  args.definitions.push({key: 'probe.second', threshold: 4});
  const result = applyAchievements(args, temporaryDirectory(t));
  assert.deepEqual(result.configuration.ordinary.map(r => [r.serial, r.threshold]), [[2, 2], [3, 4]]);
  const raw = file => container(fs.readFileSync(file));
  assert.deepEqual(fields(raw(input)).filter(f => f.id !== 25), fields(raw(result.mapPath)).filter(f => f.id !== 25));
  assert.deepEqual(fields(one(raw(input), 25)).filter(f => f.id !== 3), fields(one(raw(result.mapPath), 25)).filter(f => f.id !== 3));
  const domain = one(one(raw(result.mapPath), 25), 3);
  assert.equal(one(domain, 64, 0), 19n);
  assert.deepEqual(one(fields(domain).filter(f => f.id === 4)[1].data, 77), Buffer.from('opaque entry'));
  assert.equal(result.mapping.serials.length, 2);
});

test('refuses stale provenance, unmapped and missing IDs, and unverified configuration without publishing', t => {
  const workspace = temporaryDirectory(t);
  const args = updateArgs();
  const failureCases = [
    [{...args, mapping: {...args.mapping, sourceSha256: '0'.repeat(64)}}, 'ACHIEVEMENT_SOURCE_CHANGED'],
    [{...args, mapping: {...args.mapping, levelIdentity: '123'}}, 'ACHIEVEMENT_LEVEL_MISMATCH'],
    [{...args, definitions: [{key: 'probe.unregistered', threshold: 2}]}, 'ACHIEVEMENT_BINDING_REQUIRED'],
    [{...args, mapping: {...args.mapping, serials: [{key: 'probe.first', serial: 5}]}}, 'ACHIEVEMENT_BINDING_REQUIRED'],
    [{...args, mapping: {...args.mapping, serials: [...args.mapping.serials, {key: 'probe.other', serial: 2}]}}, 'ACHIEVEMENT_BINDING_REQUIRED'],
    [{...args, definitions: [{key: 'probe.first', threshold: 0}]}, 'INVALID_ACHIEVEMENT_CONFIG'],
    [{...args, definitions: [{key: 'probe.first', threshold: 11}]}, 'INVALID_ACHIEVEMENT_CONFIG'],
    [{...args, definitions: [{key: 'probe.first', threshold: 2, rarity: 'bronze'}]}, 'INVALID_ACHIEVEMENT_CONFIG'],
    [{...args, enabled: false}, 'INVALID_ACHIEVEMENT_CONFIG'],
    [{...args, testCopyConfirmed: false}, 'INVALID_ACHIEVEMENT_CONFIG'],
    [{...args, outputName: '../escape'}, 'INVALID_ACHIEVEMENT_CONFIG'],
  ];
  for (const [params, code] of failureCases) assert.throws(() => applyAchievements(params, workspace), {code});
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test('refuses to replace a different existing output file', t => {
  const workspace = temporaryDirectory(t);
  const output = path.join(workspace, 'scenes', 'saves', 'fixed.gil');
  fs.mkdirSync(path.dirname(output), {recursive: true});
  fs.writeFileSync(output, 'existing file');
  assert.throws(() => applyAchievements(updateArgs(editorSample, {outputName: 'fixed'}), workspace), {
    code: 'ACHIEVEMENT_OUTPUT_CONFLICT',
  });
  assert.equal(fs.readFileSync(output, 'utf8'), 'existing file');
  assert.deepEqual(fs.readdirSync(path.dirname(output)), ['fixed.gil']);
});

test('rejects a GIA or unknown container kind even under a .gil filename', t => {
  const workspace = temporaryDirectory(t);
  for (const kind of [3, 99]) {
    const bytes = fs.readFileSync(editorSample);
    bytes.writeUInt32BE(kind, 12);
    const file = path.join(workspace, `wrong-kind-${kind}.gil`);
    fs.writeFileSync(file, bytes);
    assert.throws(() => inspectAchievements({mapPath: file}), {code: 'INVALID_GIL'});
    const args = updateArgs();
    args.mapPath = file;
    args.mapping.sourceSha256 = createHash('sha256').update(bytes).digest('hex');
    assert.throws(() => applyAchievements(args, workspace), {code: 'INVALID_GIL'});
  }
});

test('does not follow a redirected workspace output directory', t => {
  const workspace = temporaryDirectory(t);
  const elsewhere = temporaryDirectory(t);
  fs.symlinkSync(elsewhere, path.join(workspace, 'scenes'), 'junction');
  assert.throws(() => applyAchievements(updateArgs(), workspace), {code: 'INVALID_WORKSPACE'});
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

function publicationWorker(args, workspace, crash, barrier) {
  return new Worker(`
    const fs = require('node:fs');
    const {parentPort, workerData} = require('node:worker_threads');
    (async () => {
      const {applyAchievements} = await import(workerData.moduleUrl);
      const linkSync = fs.linkSync;
      fs.linkSync = (source, target) => {
        linkSync(source, target);
        if (workerData.crash) process.exit(91);
        parentPort.postMessage(target);
        Atomics.wait(new Int32Array(workerData.barrier), 0, 0, 15000);
      };
      applyAchievements(workerData.args, workerData.workspace);
    })().catch(error => { throw error; });
  `, {eval: true, execArgv: [], workerData: {
    args, workspace, crash, barrier,
    moduleUrl: new URL('../src/scene/achievements.mjs', import.meta.url).href,
  }});
}

function workerExit(worker) {
  return new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', resolve);
  });
}

test('recovers a completed publication when the publishing process crashed before staging cleanup', async t => {
  const workspace = temporaryDirectory(t);
  const args = updateArgs();
  assert.equal(await workerExit(publicationWorker(args, workspace, true)), 91);
  const directory = path.join(workspace, 'scenes', 'saves');
  const output = path.join(directory, fs.readdirSync(directory).find(file => file.endsWith('.gil')));
  assert.equal(fs.lstatSync(output).nlink, 2);
  const result = applyAchievements(args, workspace);
  assert.equal(result.mapPath, output);
  assert.equal(result.configuration.ordinary[0].threshold, 2);
  assert.equal(fs.lstatSync(output).nlink, 1);
  assert.deepEqual(fs.readdirSync(directory), [path.basename(output)]);
});

test('concurrent identical publication reuses verified bytes before the first writer cleans staging', async t => {
  const workspace = temporaryDirectory(t);
  const args = updateArgs();
  const barrier = new Int32Array(new SharedArrayBuffer(4));
  const worker = publicationWorker(args, workspace, false, barrier.buffer);
  const exit = workerExit(worker);
  try {
    const published = await Promise.race([new Promise(resolve => worker.once('message', resolve)), exit]);
    assert.equal(typeof published, 'string');
    assert.equal(applyAchievements(args, workspace).mapPath, published);
  } finally {
    Atomics.store(barrier, 0, 1);
    Atomics.notify(barrier, 0);
    assert.equal(await exit, 0);
  }
});

test('does not reuse a foreign hard link even when its bytes match', t => {
  const workspace = temporaryDirectory(t);
  const external = temporaryDirectory(t);
  const args = updateArgs(editorSample, {outputName: 'fixed'});
  const result = applyAchievements(args, workspace);
  fs.linkSync(result.mapPath, path.join(external, 'foreign.gil'));
  assert.throws(() => applyAchievements(args, workspace), {code: 'ACHIEVEMENT_OUTPUT_CONFLICT'});
  assert.equal(fs.lstatSync(result.mapPath).nlink, 2);
});
