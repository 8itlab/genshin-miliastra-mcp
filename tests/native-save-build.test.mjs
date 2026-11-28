import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {loadGiaProto} from 'genshin-ts/injector/proto';
import {container, fields} from '../src/scene/wire.mjs';
import {graphSlot} from '../src/scene/native-save-graph.mjs';
import {buildNativeSaveGraph, nativeSaveBuildMarkers} from '../src/scene/native-save-build.mjs';
import {ids, stockSaveBuild, syntheticSaveBuild} from './fixtures/native-save-build.mjs';
import {nativeSaveConfigFixture} from './fixtures/native-save-config.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function setup(t, source, stock) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-native-build-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const mapPath = path.join(workspace, 'target.gil');
  const witnessMapPath = path.join(workspace, 'witness.gil');
  fs.writeFileSync(mapPath, source);
  fs.writeFileSync(witnessMapPath, source);
  const args = {mapPath, witnessMapPath, sourceSha256: sha(source), witnessSha256: sha(source),
    levelIdentity: ids.level, graphId: ids.target, witnessGraphId: ids.witness,
    binding: {templateId: ids.template, structId: ids.structure, member: 'value'}, ...stock};
  return {args, call: (override = {}) => buildNativeSaveGraph({...args, ...override}, workspace),
    unchanged() {
      assert.deepEqual(fs.readFileSync(mapPath), source);
      assert.deepEqual(fs.readFileSync(witnessMapPath), source);
    }, noOutput: () => assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false)};
}

test('native save build rejects a stale target before publishing any files', t => {
  const fixture = setup(t, nativeSaveConfigFixture(), {compiledGia: Buffer.alloc(0), compiledIr: Buffer.from('[]')});
  assert.throws(() => fixture.call({sourceSha256: '0'.repeat(64)}), {code: 'NATIVE_SAVE_BUILD_STALE'});
  fixture.unchanged();
  fixture.noOutput();
});

test('native save build keeps unknown affiliations and stock dataflow in a new player graph', t => {
  const fixture = setup(t, syntheticSaveBuild(), stockSaveBuild());
  const built = fixture.call();
  assert.equal(built.graph.nodeCount, 12);
  assert.equal(built.playerTemplateId, ids.player);
  assert.equal(built.verification.status, 'static-readback-verified');
  assert.equal(built.verification.runtime, 'unknown');
  const output = fs.readFileSync(built.mapPath);
  assert.equal(sha(output), built.outputSha256);
  const before = container(fs.readFileSync(fixture.args.mapPath)), after = container(output);
  const graph = graphSlot(after, ids.target);
  assert.ok(graph.withGraph(Buffer.alloc(0)).equals(graphSlot(before, ids.target).withGraph(Buffer.alloc(0))));
  const witness = graphSlot(before, ids.witness).bytes;
  const affiliationsOf = bytes => fields(bytes).filter(part => part.id === 7).map(part => part.raw);
  assert.deepEqual(affiliationsOf(graph.bytes), affiliationsOf(witness));
  const {nodeGraphMessage} = loadGiaProto();
  const lowered = nodeGraphMessage.decode(graph.bytes);
  const assemble = lowered.nodes.find(node => node.genericId.nodeId === ids.assemble);
  const split = lowered.nodes.find(node => node.genericId.nodeId === ids.split);
  assert.equal(assemble.pins[0].type, 3);
  assert.equal(assemble.pins[0].connects[0].id, 1);
  assert.equal(assemble.pins[0].connects[0].connect.index, 3);
  const conversion = lowered.nodes.find(node => node.nodeIndex === 9);
  assert.equal(conversion.pins[0].connects[0].id, split.nodeIndex);
  for (const marker of Object.values(nativeSaveBuildMarkers)) assert.equal(graph.bytes.includes(Buffer.from(marker)), false);
  assert.deepEqual(fixture.call(stockSaveBuild()), built);
  fixture.unchanged();
});

test('native save build preserves zero and signed integer literals through assembly', t => {
  const fixture = setup(t, syntheticSaveBuild(), stockSaveBuild());
  const {nodeGraphMessage} = loadGiaProto();
  for (const value of [-17, 0]) {
    const output = fixture.call(stockSaveBuild({token: value}));
    const graph = graphSlot(container(fs.readFileSync(output.mapPath)), ids.target);
    const assemble = nodeGraphMessage.decode(graph.bytes).nodes.find(node => node.genericId.nodeId === ids.assemble);
    assert.equal(assemble.pins[0].value.bInt.val, value);
    assert.equal(assemble.pins[0].connects.length, 0);
  }
  fixture.unchanged();
});

test('native save build rejects incompatible witnesses, caller source, and targets without publishing', t => {
  const stock = stockSaveBuild();
  const testFailure = (source, compiled, code, override) => {
    const fixture = setup(t, source, compiled);
    assert.throws(() => fixture.call(override), {code});
    fixture.unchanged();
    fixture.noOutput();
  };
  testFailure(syntheticSaveBuild({occupied: true}), stock, 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH');
  testFailure(syntheticSaveBuild({mounted: false}), stock, 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH');
  testFailure(syntheticSaveBuild({ambiguous: true}), stock, 'NATIVE_SAVE_BUILD_UNSUPPORTED');
  testFailure(syntheticSaveBuild({badAffiliation: true}), stock, 'NATIVE_SAVE_BUILD_UNSUPPORTED');
  testFailure(syntheticSaveBuild(), stock, 'NATIVE_SAVE_BUILD_UNSUPPORTED', {
    binding: {templateId: ids.template, structId: ids.structure, member: 'missing'},
  });
  testFailure(syntheticSaveBuild(), stockSaveBuild({guarded: false}), 'NATIVE_SAVE_BUILD_UNGUARDED_READ');
  testFailure(syntheticSaveBuild(), stockSaveBuild({guardLiteral: -1}), 'NATIVE_SAVE_BUILD_UNGUARDED_READ');
  testFailure(syntheticSaveBuild(), stockSaveBuild({leaked: true}), 'NATIVE_SAVE_BUILD_INVALID_STOCK');
  const altered = JSON.parse(stock.compiledIr);
  altered[0].nodes.find(node => node.id === 7).next = [{node_id: 10, source_index: 1}];
  testFailure(syntheticSaveBuild(), {...stock, compiledIr: Buffer.from(JSON.stringify(altered))}, 'NATIVE_SAVE_BUILD_INVALID_STOCK');
});
