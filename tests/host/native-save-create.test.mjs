import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {Service} from '../../src/core.mjs';
import {inspectAchievementBytes} from '../../src/scene/achievements.mjs';
import {container, field, one, replace, wrap} from '../../src/scene/wire.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';
import {crossLevelSaveBuild, ids} from '../fixtures/native-save-build.mjs';
import {
  nativeSaveRegistrationTarget,
  nativeSaveRegistrationWitness,
  nativeSaveRegistrationWitnessIdentity,
} from '../fixtures/native-save-registration.mjs';

const name = 'scene_create_native_save';
const code = `import {g} from 'genshin-ts/runtime/core';
g.server({id: __MCP_GRAPH_ID__, name: __MCP_GRAPH_NAME__});`;

function setup(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-native-create-host-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const candidateFiles = () => fs.readdirSync(workspace, {recursive: true}).filter(entry => entry.endsWith('.gil')).sort();
  const add = (name, bytes, info) => {
    const mapPath = path.join(workspace, name + '.gil');
    fs.writeFileSync(mapPath, bytes);
    return {mapPath, sourceSha256: sha(bytes), ...info};
  };
  const {target: registered, witness, witnessLevelIdentity} = crossLevelSaveBuild();
  const args = {
    target: add('target', fs.readFileSync(nativeSaveRegistrationTarget), {levelIdentity: '1073742706'}),
    donor: add('registration', nativeSaveRegistrationWitness(), nativeSaveRegistrationWitnessIdentity),
    witness: add('witness', witness, {levelIdentity: witnessLevelIdentity, graphId: ids.witness}),
    member: 'token', playerGraph: {name: '_GSTS_OneCallHost', code},
    button: {name: 'WriteNative101', key: 7, position: [0, -180]}, testCopyConfirmed: true,
  };
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tool = toolRegistry(service).find(tool => tool.name === name);
  const scratchEntries = () => fs.readdirSync(workspace).filter(entry => entry.startsWith('.native-save-create-'));
  return {args, service, tool, candidateFiles, scratchEntries, add, registered};
}

test('MCP accepts pinned target, registration, and graph inputs and rejects incompatible argument shapes', t => {
  const {args, tool} = setup(t);
  assert.equal(tool.readOnly, false);
  assert.deepEqual(tool.schema.parse(args), args);
  const {button, ...withoutButton} = args;
  assert.deepEqual(tool.schema.parse(withoutButton), withoutButton);
  for (const override of [
    {testCopyConfirmed: false}, {compiledGia: 'base64'}, {compiledIr: '{}'},
    {target: {...args.target, levelIdentity: 1073742706}},
    {donor: {...args.donor, sourceSha256: 'stale'}},
    {witness: {...args.witness, graphId: 0}},
    {playerGraph: {...args.playerGraph, name: '../unsafe'}},
    {button: {...button, position: [0, -451]}},
  ]) assert.equal(tool.schema.safeParse({...args, ...override}).success, false);
});

test('MCP rejects stale or mismatched identities and outside sources without publishing a candidate', async t => {
  const {args, tool, candidateFiles} = setup(t);
  const initial = candidateFiles();
  for (const role of ['target', 'donor', 'witness']) {
    for (const [overrides, code] of [
      [{sourceSha256: '0'.repeat(64)}, 'NATIVE_SAVE_CREATE_INPUT_CHANGED'],
      [{levelIdentity: '1073743199'}, 'NATIVE_SAVE_CREATE_LEVEL_MISMATCH'],
      [{mapPath: nativeSaveRegistrationTarget}, 'PATH_OUTSIDE_ROOTS'],
    ]) {
      const failure = await invokeTool(tool, {...args, [role]: {...args[role], ...overrides}});
      assert.equal(failure.structuredContent.error.code, code, role);
      assert.equal(failure.structuredContent.error.details.compositionStage, 'input');
      assert.deepEqual(candidateFiles(), initial);
    }
    assert.equal(sha(fs.readFileSync(args[role].mapPath)), args[role].sourceSha256);
  }
});

test('reserved graph metadata must occur in the matching imported server builder options', async t => {
  const {args, tool, candidateFiles, scratchEntries} = setup(t);
  const initial = candidateFiles();
  for (const source of [
    code.replace('__MCP_GRAPH_ID__', '1073741826'),
    code.replace('__MCP_GRAPH_NAME__', '"__MCP_GRAPH_NAME__"'),
    code + '\nconst duplicate = __MCP_GRAPH_ID__;',
    code.replace('genshin-ts/runtime/core', './some-other-builder'),
  ]) {
    const failure = await invokeTool(tool, {...args, playerGraph: {...args.playerGraph, code: source}});
    assert.equal(failure.structuredContent.error.code, 'NATIVE_SAVE_CREATE_SOURCE_UNSUPPORTED');
    assert.equal(failure.structuredContent.error.details.compositionStage, 'graph-source');
    assert.deepEqual(candidateFiles(), initial);
    assert.deepEqual(scratchEntries(), []);
  }
});

test('the direct service checks copy confirmation and the MCP call cannot replace an existing registration', async t => {
  const {args, service, tool, candidateFiles, scratchEntries, add, registered} = setup(t);
  const {testCopyConfirmed, ...unconfirmed} = args;
  await assert.rejects(service.createNativeSave(unconfirmed), {code: 'INVALID_ARGUMENT'});
  const target = add('already-registered', registered, {levelIdentity: ids.level});
  const initial = candidateFiles();
  const failure = await invokeTool(tool, {...args, target});
  assert.equal(failure.structuredContent.error.code, 'NATIVE_SAVE_REGISTRATION_TARGET_OCCUPIED');
  assert.equal(failure.structuredContent.error.details.compositionStage, 'registration');
  assert.deepEqual(candidateFiles(), initial);
  assert.deepEqual(scratchEntries(), []);
  assert.equal(sha(fs.readFileSync(target.mapPath)), target.sourceSha256);
});

function withAchievementBindings(args) {
  const achievementBindings = {sourceSha256: args.target.sourceSha256, levelIdentity: args.target.levelIdentity,
    configVersion: 'probe-v1', serials: [{key: 'probe.first', serial: 2}]};
  const playerGraph = {...args.playerGraph, code: `import {g} from 'genshin-ts/runtime/core';
g.server({id: __MCP_GRAPH_ID__, name: __MCP_GRAPH_NAME__}).on('whenEntityIsCreated', (event, f) => {
  f.setAchievementProgressTally(event.eventSourceEntity, achievementSerial('probe.first'), 1n);
});`};
  return {...args, playerGraph, achievementBindings};
}

test('MCP native create anchors ordinary achievement bindings to the original target and rejects invalid mappings', async t => {
  const {args, tool, candidateFiles, scratchEntries} = setup(t);
  const request = withAchievementBindings(args);
  const {achievementBindings} = request;
  assert.deepEqual(tool.schema.parse(request), request);
  assert.equal(tool.schema.safeParse({...request, achievementBindings: {...achievementBindings, unchecked: true}}).success, false);
  const initial = candidateFiles();
  for (const [bindings, error] of [
    [{...achievementBindings, sourceSha256: args.donor.sourceSha256}, 'ACHIEVEMENT_SOURCE_CHANGED'],
    [{...achievementBindings, levelIdentity: args.witness.levelIdentity}, 'ACHIEVEMENT_LEVEL_MISMATCH'],
    [{...achievementBindings, serials: [{key: 'probe.other', serial: 2}]}, 'ACHIEVEMENT_BINDING_UNKNOWN_KEY'],
    [{...achievementBindings, serials: [{key: 'probe.first', serial: 917}]}, 'ACHIEVEMENT_BINDING_UNREGISTERED_SERIAL'],
  ]) {
    const response = await invokeTool(tool, {...request, achievementBindings: bindings});
    assert.equal(response.structuredContent.error.code, error);
    assert.equal(response.structuredContent.error.details.compositionStage,
      error === 'ACHIEVEMENT_BINDING_UNKNOWN_KEY' ? 'graph-build' : 'achievement-bindings');
    assert.deepEqual(candidateFiles(), initial);
    assert.deepEqual(scratchEntries(), []);
  }
  for (const {mapPath, sourceSha256} of [args.target, args.donor, args.witness]) assert.equal(sha(fs.readFileSync(mapPath)), sourceSha256);
});

test('MCP native create rejects a changed staged achievement domain even when the ordinary serials still decode', async t => {
  const {args, tool, candidateFiles, scratchEntries} = setup(t);
  const initial = candidateFiles();
  const write = fs.writeFileSync;
  const workspace = path.dirname(args.target.mapPath);
  let changedStage = false;
  t.mock.method(fs, 'writeFileSync', (filename, bytes, options) => {
    if (typeof filename === 'string' && filename.startsWith(workspace + path.sep) && path.basename(filename) === 'mounted.gil') {
      const payload = container(bytes);
      const updated = Buffer.concat([one(payload, 25), field(777, 0, 1)]);
      const modified = wrap(bytes, replace(payload, 25, 2, updated));
      assert.deepEqual(inspectAchievementBytes(filename, modified).configuration, inspectAchievementBytes(filename, bytes).configuration);
      changedStage = true;
      return write(filename, modified, options);
    }
    return write(filename, bytes, options);
  });
  const response = await invokeTool(tool, withAchievementBindings(args));
  assert.equal(changedStage, true);
  assert.equal(response.structuredContent.error.code, 'NATIVE_SAVE_CREATE_READBACK_MISMATCH');
  assert.equal(response.structuredContent.error.details.compositionStage, 'achievement-bindings');
  assert.deepEqual(candidateFiles(), initial);
  assert.deepEqual(scratchEntries(), []);
});
