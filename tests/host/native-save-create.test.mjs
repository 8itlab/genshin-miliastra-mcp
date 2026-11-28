import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {Service} from '../../src/core.mjs';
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
