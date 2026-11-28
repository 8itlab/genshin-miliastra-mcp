import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {ROOT, Service} from '../../src/core.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';

const name = 'scene_build_native_save_graph';
const sample = path.join(ROOT, 'tests', 'fixtures', 'editor-2026-11-18-terrain-sample.gil');

function setup(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-native-build-host-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const mapPath = path.join(workspace, 'target.gil'), witnessMapPath = path.join(workspace, 'witness.gil');
  const bytes = fs.readFileSync(sample);
  fs.writeFileSync(mapPath, bytes);
  fs.writeFileSync(witnessMapPath, bytes);
  const args = {mapPath, witnessMapPath, sourceSha256: sha(bytes), witnessSha256: sha(bytes),
    levelIdentity: '1073742706', graphId: 1073741825, witnessGraphId: 1073741825,
    code: "const wrong: number = 'not a number';", binding: {templateId: 1073741825, structId: 1077936129, member: 'token'},
    protocol: 'native-save-v1', testCopyConfirmed: true};
  return {workspace, args, bytes};
}

test('MCP capabilities expose the public native persistence and achievement tools', async t => {
  const {workspace} = setup(t);
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const capabilityTool = toolRegistry(service).find(tool => tool.name === 'get_capabilities');
  const publicNames = new Set(toolRegistry().map(tool => tool.name));
  const capabilities = await invokeTool(capabilityTool, {});
  assert.equal(capabilities.isError, undefined);
  for (const name of [
    'scene_inspect_save_config', 'scene_validate_save_config', 'scene_apply_save_config',
    'scene_compare_native_save_upgrade', 'scene_copy_native_save_registration', 'scene_copy_native_save_graph',
    'scene_build_native_save_graph', 'scene_create_native_save',
    'scene_inspect_achievements', 'scene_apply_achievements', 'scene_copy_issued_achievements', 'write_graphs',
  ]) {
    assert.ok(publicNames.has(name), `${name} must be in the public MCP registry`);
    assert.ok(capabilities.structuredContent.supported.includes(name), `${name} must be discoverable in get_capabilities`);
  }
});

test('MCP parses the native build protocol and rejects undeclared binary inputs and stale saves before staging', async t => {
  const {workspace, args} = setup(t);
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tool = toolRegistry(service).find(tool => tool.name === name);
  assert.equal(tool.readOnly, false);
  assert.deepEqual(tool.schema.parse(args), args);
  const crossLevel = {...args, witnessLevelIdentity: '1073742010'};
  assert.deepEqual(tool.schema.parse(crossLevel), crossLevel);
  for (const override of [{protocol: 'unknown'}, {testCopyConfirmed: false}, {compiledGia: 'base64'}, {compiledIr: '{}'},
    {witnessLevelIdentity: '0'}, {witnessLevelIdentity: 1073742010}, {witnessLevelIdentity: null}]) {
    assert.equal(tool.schema.safeParse({...args, ...override}).success, false);
  }
  const entries = fs.readdirSync(workspace);
  for (const key of ['sourceSha256', 'witnessSha256']) {
    const failure = await invokeTool(tool, {...crossLevel, [key]: '0'.repeat(64)});
    assert.equal(failure.structuredContent.error.code, 'NATIVE_SAVE_BUILD_STALE');
    assert.deepEqual(fs.readdirSync(workspace), entries);
  }
  const outside = await invokeTool(tool, {...crossLevel, witnessMapPath: sample});
  assert.equal(outside.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS');
  assert.deepEqual(fs.readdirSync(workspace), entries);
  const liveDirectory = path.join(workspace, 'BeyondLocal');
  const liveService = new Service({workspace: liveDirectory, saveRoots: [workspace], allowLive: true});
  const liveTool = toolRegistry(liveService).find(tool => tool.name === name);
  const live = await invokeTool(liveTool, args);
  assert.equal(live.structuredContent.error.code, 'INVALID_WORKSPACE');
  assert.deepEqual(fs.readdirSync(liveDirectory), []);
});

test('direct Service calls require the existing copy confirmation and protocol before reading inputs', async t => {
  const {workspace, args} = setup(t);
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  service.assertRead = () => { throw new Error('The service read an input before validating the request'); };
  const {testCopyConfirmed, ...unconfirmed} = args;
  for (const request of [unconfirmed, {...args, testCopyConfirmed: false}, {...args, protocol: 'unknown'}]) {
    await assert.rejects(service.buildNativeSaveGraph(request), {code: 'INVALID_ARGUMENT'});
  }
});

test('MCP native build rejects mismatched ordinary achievement bindings without staging a candidate', async t => {
  const {workspace, args, bytes} = setup(t);
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tool = toolRegistry(service).find(tool => tool.name === name);
  const code = `import {g} from 'genshin-ts/runtime/core';
g.server({id: ${args.graphId}, name: '_GSTS_PtStage'}).on('whenEntityIsCreated', (event, f) => {
  f.setAchievementProgressTally(event.eventSourceEntity, achievementSerial('probe.first'), 1n);
});`;
  const achievementBindings = {sourceSha256: args.sourceSha256, levelIdentity: args.levelIdentity,
    configVersion: 'probe-v1', serials: [{key: 'probe.first', serial: 2}]};
  const request = {...args, code, achievementBindings};
  assert.deepEqual(tool.schema.parse(request), request);
  assert.equal(tool.schema.safeParse({...request, achievementBindings: {...achievementBindings, unchecked: true}}).success, false);
  const entries = fs.readdirSync(workspace, {recursive: true});
  for (const [bindings, error] of [
    [{...achievementBindings, sourceSha256: '0'.repeat(64)}, 'ACHIEVEMENT_SOURCE_CHANGED'],
    [{...achievementBindings, levelIdentity: '1073742010'}, 'ACHIEVEMENT_LEVEL_MISMATCH'],
    [{...achievementBindings, serials: [{key: 'probe.other', serial: 2}]}, 'ACHIEVEMENT_BINDING_UNKNOWN_KEY'],
    [{...achievementBindings, serials: [{key: 'probe.first', serial: 917}]}, 'ACHIEVEMENT_BINDING_UNREGISTERED_SERIAL'],
  ]) {
    const response = await invokeTool(tool, {...request, achievementBindings: bindings});
    assert.equal(response.structuredContent.error.code, error);
    assert.deepEqual(fs.readdirSync(workspace, {recursive: true}), entries);
  }
  for (const filename of [args.mapPath, args.witnessMapPath]) assert.deepEqual(fs.readFileSync(filename), bytes);
});

test('CLI reports the ordinary compiler diagnostics and publishes no GIL on a type failure', t => {
  const {workspace, args, bytes} = setup(t);
  const argsPath = path.join(workspace, 'cli-args.json');
  fs.writeFileSync(argsPath, JSON.stringify(args));
  const env = {...process.env, LOCALAPPDATA: workspace, MILIASTRA_WORKSPACE: workspace,
    MILIASTRA_SAVE_ROOTS: '[]', MILIASTRA_ALLOW_LIVE_WRITE: '0'};
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts/dev/mcp_cli.mjs'), 'call', name, argsPath], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  assert.ifError(cli.error);
  assert.equal(cli.status, 1, cli.stderr || cli.stdout);
  const {result} = JSON.parse(cli.stdout);
  assert.equal(result.error.code, 'TYPECHECK_FAILED');
  assert.match(result.error.details.diagnostics, /TS2322/);
  assert.equal(fs.existsSync(path.join(workspace, 'scenes', 'saves')), false);
  assert.ok(!fs.readdirSync(workspace).some(entry => entry.startsWith('.native-save-build-')));
  for (const file of [args.mapPath, args.witnessMapPath]) assert.deepEqual(fs.readFileSync(file), bytes);
});
