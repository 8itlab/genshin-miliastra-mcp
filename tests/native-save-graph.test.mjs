import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../src/adapter.mjs';
import {Service} from '../src/core.mjs';
import {invokeTool, toolRegistry} from '../src/tool-registry.mjs';
import {container, field, one, replace, wrap} from '../src/scene/wire.mjs';
import {nativeSaveConfigFixture} from './fixtures/native-save-config.mjs';

const graphId = 1073741825;
const levelIdentity = '1073742001';
const structId = 1077936131;
const num = (id, value) => field(id, 0, value);
const msg = (id, ...parts) => field(id, 2, Buffer.concat(parts));
const text = (id, value) => field(id, 2, Buffer.from(value));
const header = (klass, kind, id) => msg(1, num(1, klass), num(2, 20000), num(3, kind), num(5, id));
const info = [header(10001, 22000, 50), num(2, 175), num(3, 1), msg(100, num(1, structId))];
const opaque = Buffer.from([0xff, 0xfe, 0xfd]);
const graph = (witness, name = 'Player Graph') => Buffer.concat([
  header(10000, 21001, graphId), text(2, name),
  msg(3, num(1, 1), msg(8, num(1, 7), msg(100, num(1, 123)))),
  ...(witness ? [
    msg(3, num(1, 2), field(2, 2, one(info[0], 1)), msg(4, num(4, 26), field(99, 2, opaque)), msg(10, ...info)),
    msg(7, msg(1, ...info), msg(2, num(1, 23)), field(3, 2, opaque)),
  ] : []),
]);

function gil(witness, {enabled = true, name, mount = true, duplicate = false} = {}) {
  const sample = nativeSaveConfigFixture({
    editorVersion: 'CNRELWin7.2.0', readableTemplate: true, integerStructure: true, boundTemplate: true, templateEnabled: enabled,
  });
  const payload = container(sample);
  const cell = field(1, 2, graph(witness, name));
  return wrap(sample, Buffer.concat([
    replace(payload, 10, 2, Buffer.concat([msg(1, cell, ...(duplicate ? [cell] : [])), one(payload, 10)])),
    msg(4, msg(1, num(1, 1086324737), num(2, 1000000),
      ...(mount ? [msg(7, num(1, 3), msg(13, msg(1, msg(1, num(1, 1), num(2, graphId), num(501, 20000)))))] : []))),
    msg(46, msg(1, num(1, witness ? 200 : 100), num(2, witness ? 201 : 101)), msg(1, num(1, 20), num(2, 21))),
  ]));
}

function setup(t, target = gil(false), witness = gil(true)) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-native-graph-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tool = toolRegistry(service).find(item => item.name === 'scene_copy_native_save_graph');
  const mapPath = path.join(workspace, 'target.gil'), witnessMapPath = path.join(workspace, 'witness.gil');
  fs.writeFileSync(mapPath, target);
  fs.writeFileSync(witnessMapPath, witness);
  const args = {mapPath, witnessMapPath, sourceSha256: sha(target), witnessSha256: sha(witness), levelIdentity, graphId, testCopyConfirmed: true};
  return {call: override => invokeTool(tool, {...args, ...override}), workspace, args};
}

test('native save graph MCP copies the whole witness graph and preserves the target context and source files', async t => {
  const target = gil(false), witness = gil(true);
  const {call, workspace, args} = setup(t, target, witness);
  const result = await call();
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
  const out = result.structuredContent;
  assert.equal(out.verification.status, 'static-readback-verified');
  assert.equal(out.verification.runtime, 'unknown');
  assert.equal(out.levelIdentity, levelIdentity);
  assert.equal(out.graphSha256, sha(graph(true)));
  assert.equal(path.dirname(out.mapPath), path.join(fs.realpathSync(workspace), 'scenes', 'saves'));
  const output = fs.readFileSync(out.mapPath);
  assert.equal(sha(output), out.outputSha256);
  const targetRoot = container(target), targetLibrary = one(targetRoot, 10);
  assert.deepEqual(container(output), replace(targetRoot, 10, 2, replace(targetLibrary, 1, 2, msg(1, graph(true)))));
  assert.deepEqual(fs.readFileSync(args.mapPath), target);
  assert.deepEqual(fs.readFileSync(args.witnessMapPath), witness);
  assert.deepEqual((await call()).structuredContent, out);
  const reuseAsInput = await call({mapPath: out.mapPath, sourceSha256: out.outputSha256});
  assert.equal(reuseAsInput.structuredContent.error.code, 'NATIVE_SAVE_GRAPH_OUTPUT_CONFLICT');
  const independentCopy = await call({mapPath: out.mapPath, sourceSha256: out.outputSha256, outputName: 'second-copy'});
  assert.equal(independentCopy.structuredContent.changed, false);
  assert.notEqual(independentCopy.structuredContent.mapPath, out.mapPath);
});

test('native save graph MCP rejects source drift, different identities and unverified context', async t => {
  const rejection = async (target, witness, code, override) => {
    const {call, workspace} = setup(t, target, witness);
    const result = await call(override);
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent));
    assert.equal(result.structuredContent.error.code, code);
    assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false);
  };
  const target = gil(false), witness = gil(true);
  const changeRoot = (bytes, id, wire, value) => wrap(bytes, replace(container(bytes), id, wire, value));
  await rejection(target, witness, 'NATIVE_SAVE_GRAPH_SOURCE_CHANGED', {witnessSha256: '0'.repeat(64)});
  await rejection(target, changeRoot(witness, 1, 0, 1073742002), 'NATIVE_SAVE_GRAPH_LEVEL_MISMATCH');
  await rejection(target, gil(true, {name: 'Other Graph'}), 'NATIVE_SAVE_GRAPH_GRAPH_MISMATCH');
  await rejection(target, gil(true, {duplicate: true}), 'NATIVE_SAVE_GRAPH_GRAPH_MISMATCH');
  await rejection(target, gil(true, {enabled: false}), 'NATIVE_SAVE_GRAPH_CONTEXT_MISMATCH');
  await rejection(target, gil(true, {mount: false}), 'NATIVE_SAVE_GRAPH_CONTEXT_MISMATCH');
  await rejection(target, changeRoot(witness, 6, 2, Buffer.alloc(0)), 'NATIVE_SAVE_GRAPH_CONTEXT_MISMATCH');
  await rejection(target, changeRoot(witness, 46, 2, msg(1, num(1, 200), num(2, 201), num(3, 1))), 'NATIVE_SAVE_GRAPH_CONTEXT_MISMATCH');
  await rejection(target, changeRoot(witness, 29, 2, text(1, 'CNRELWin7.1.0')), 'NATIVE_SAVE_GRAPH_UNSUPPORTED');
  await rejection(gil(false, {mount: false}), gil(true, {mount: false}), 'NATIVE_SAVE_GRAPH_UNSUPPORTED');
  await rejection(target, target, 'NATIVE_SAVE_GRAPH_UNSUPPORTED');
});

test('matching raw context cannot hide an ambiguous second player graph binding', async t => {
  const locator = (...ids) => msg(1, num(1, 1), ...ids, num(501, 20000));
  const component = (locators, ...kinds) => msg(7, ...kinds, msg(13, msg(1, ...locators)));
  const template = (components, ...kinds) => msg(1, num(1, 1086324737), ...kinds, ...components);
  const graphRef = num(2, graphId), playerKind = num(2, 1000000), graphComponent = num(1, 3);
  const regularLocator = locator(graphRef), regularComponent = component([regularLocator], graphComponent);
  const regularTemplate = template([regularComponent], playerKind);
  const withPlayer = (bytes, playerBytes) => wrap(bytes, replace(container(bytes), 4, 2, playerBytes));
  const malformed = [
    ['duplicate locator', template([component([regularLocator, regularLocator], graphComponent)], playerKind)],
    ['duplicate locator ID', template([component([regularLocator, locator(graphRef, graphRef)], graphComponent)], playerKind)],
    ['conflicting locator ID', template([component([regularLocator, locator(graphRef, num(2, graphId + 1))], graphComponent)], playerKind)],
    ['mixed locator wire types', template([component([regularLocator, locator(graphRef, text(2, 'wrong wire'))], graphComponent)], playerKind)],
    ['ambiguous component kind', template([regularComponent, component([regularLocator], graphComponent, num(1, 4))], playerKind)],
    ['invalid component kind', template([regularComponent, component([regularLocator], num(1, 4))], playerKind)],
    ['ambiguous template kind', Buffer.concat([regularTemplate, template([regularComponent], playerKind, num(2, 1000001))])],
  ];
  for (const [name, playerBytes] of malformed) {
    const target = withPlayer(gil(false), playerBytes), witness = withPlayer(gil(true), playerBytes);
    assert.deepEqual(one(container(target), 4), one(container(witness), 4), name);
    const {call, workspace, args} = setup(t, target, witness);
    const result = await call();
    assert.equal(result.structuredContent.error?.code, 'NATIVE_SAVE_GRAPH_UNSUPPORTED', name);
    assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false, name);
    assert.deepEqual(fs.readFileSync(args.mapPath), target, name);
    assert.deepEqual(fs.readFileSync(args.witnessMapPath), witness, name);
  }
});
