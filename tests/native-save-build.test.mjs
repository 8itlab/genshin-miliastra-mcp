import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {loadGiaProto} from 'genshin-ts/injector/proto';
import {container, field, fields, one, replace, wrap} from '../src/scene/wire.mjs';
import {graphSlot} from '../src/scene/native-save-graph.mjs';
import {buildNativeSaveGraph, nativeSaveBuildMarkers} from '../src/scene/native-save-build.mjs';
import {crossLevelSaveBuild, ids, stockSaveBuild, syntheticSaveBuild} from './fixtures/native-save-build.mjs';
import {nativeSaveConfigFixture} from './fixtures/native-save-config.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function setup(t, source, stock, witness = source) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-native-build-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const mapPath = path.join(workspace, 'target.gil');
  const witnessMapPath = path.join(workspace, 'witness.gil');
  fs.writeFileSync(mapPath, source);
  fs.writeFileSync(witnessMapPath, witness);
  const args = {mapPath, witnessMapPath, sourceSha256: sha(source), witnessSha256: sha(witness),
    levelIdentity: ids.level, graphId: ids.target, witnessGraphId: ids.witness,
    binding: {templateId: ids.template, structId: ids.structure, member: 'value'}, ...stock};
  return {args, call: (override = {}) => buildNativeSaveGraph({...args, ...override}, workspace),
    unchanged() {
      assert.deepEqual(fs.readFileSync(mapPath), source);
      assert.deepEqual(fs.readFileSync(witnessMapPath), witness);
    }, noOutput: () => assert.equal(fs.existsSync(path.join(workspace, 'scenes')), false)};
}

test('native save build rejects a stale target before publishing any files', t => {
  const fixture = setup(t, nativeSaveConfigFixture(), {compiledGia: Buffer.alloc(0), compiledIr: Buffer.from('[]')});
  assert.throws(() => fixture.call({sourceSha256: '0'.repeat(64)}), {code: 'NATIVE_SAVE_BUILD_STALE'});
  fixture.unchanged();
  fixture.noOutput();
});

test('native save build requires cross-level opt-in and preserves the target level and slot length', t => {
  const {target, witness, witnessLevelIdentity} = crossLevelSaveBuild();
  const fixture = setup(t, target, stockSaveBuild(), witness);
  assert.throws(() => fixture.call(), {code: 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH'});
  assert.throws(() => fixture.call({witnessLevelIdentity: ids.level}), {code: 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH'});
  assert.throws(() => fixture.call({witnessLevelIdentity: String(Number(ids.level) + 2)}), {code: 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH'});
  fixture.noOutput();
  const built = fixture.call({witnessLevelIdentity});
  assert.equal(built.levelIdentity, ids.level);
  assert.equal(built.witnessLevelIdentity, witnessLevelIdentity);
  assert.equal(built.verification.officialImport, 'unknown');
  const output = container(fs.readFileSync(built.mapPath)), before = container(target);
  assert.equal(one(output, 1, 0), BigInt(ids.level));
  assert.deepEqual(graphSlot(output, ids.target).withGraph(Buffer.alloc(0)), graphSlot(before, ids.target).withGraph(Buffer.alloc(0)));
  assert.deepEqual(fixture.call({witnessLevelIdentity}), built);
  fixture.unchanged();
});

test('native save build rejects copied witness references and changed cross-level registration bytes', t => {
  const stock = stockSaveBuild();
  const referenceCases = [Number(ids.level) + 1, ids.witness, ids.player, ids.structure].map(foreignId => ({foreignId}));
  for (const scenario of [...referenceCases, {scalarCollision: true}]) {
    const profile = crossLevelSaveBuild(scenario);
    const fixture = setup(t, profile.target, stock, profile.witness);
    assert.throws(() => fixture.call({witnessLevelIdentity: profile.witnessLevelIdentity}),
      {code: 'NATIVE_SAVE_BUILD_WITNESS_REFERENCE'});
    fixture.noOutput();
    fixture.unchanged();
  }
  const {target, witness, witnessLevelIdentity} = crossLevelSaveBuild();
  const root = container(witness);
  const tab = fields(one(root, 6)).find(row => row.id === 1 && one(row.data, 1, 0) === 31n);
  const alteredTab = field(1, 2, Buffer.concat([tab.data, field(1900, 0, 1)]));
  const registry = Buffer.concat(fields(one(root, 6)).map(row => row.raw.equals(tab.raw) ? alteredTab : row.raw));
  const changed = wrap(witness, replace(root, 6, 2, registry));
  const drift = setup(t, target, stock, changed);
  assert.throws(() => drift.call({witnessLevelIdentity}), {code: 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH'});
  drift.noOutput();
  drift.unchanged();
  const outOfRange = crossLevelSaveBuild({witnessLength: 3});
  const length = setup(t, outOfRange.target, stock, outOfRange.witness);
  assert.throws(() => length.call({witnessLevelIdentity}), {code: 'NATIVE_SAVE_BUILD_CONTEXT_MISMATCH'});
  length.noOutput();
  length.unchanged();
});

test('cross-level native save build rejects an assembly literal that also retains an old witness link', t => {
  const profile = crossLevelSaveBuild({assembleWitnessEdge: true});
  const fixture = setup(t, profile.target, stockSaveBuild({token: 101}), profile.witness);
  assert.throws(() => fixture.call({witnessLevelIdentity: profile.witnessLevelIdentity}),
    {code: 'NATIVE_SAVE_BUILD_WITNESS_WIRING'});
  fixture.noOutput();
  fixture.unchanged();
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
