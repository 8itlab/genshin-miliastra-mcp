import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {ROOT, Service} from '../../src/core.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';

const fixture = path.join(ROOT, 'tests', 'fixtures', 'editor-2026-11-18-terrain-sample.gil');
const savedGils = workspace => fs.readdirSync(workspace, {recursive: true}).filter(file => file.endsWith('.gil')).sort();

test('write_graphs verifies opt-in bindings and publishes only a complete compiled batch', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-bound-achievement-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const original = path.join(workspace, 'terrain.gil');
  fs.copyFileSync(fixture, original);
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tools = toolRegistry(service);
  const add = tools.find(tool => tool.name === 'scene_add_graph');
  const write = tools.find(tool => tool.name === 'write_graphs');
  const create = async (mapPath, name) => {
    const response = await invokeTool(add, {mapPath, name, attachToPrefab: 'player'});
    assert.equal(response.isError, undefined, JSON.stringify(response.structuredContent));
    return response.structuredContent;
  };
  const first = await create(original, 'AchievementBindingFirst');
  const second = await create(first.mapPath, 'AchievementBindingSecond');
  const mapPath = second.mapPath;
  const source = fs.readFileSync(mapPath);
  const achievementBindings = {sourceSha256: sha(source), levelIdentity: '1073742706', configVersion: 'host-v1',
    serials: [{key: 'probe.first', serial: 2}]};
  const graph = ({graphId, name}, body) => ({graphId, code: `
    import {g} from 'genshin-ts/runtime/core';
    g.server({id: ${graphId}, name: '${name}'}).on('whenUiControlGroupIsTriggered', (event, f) => {
      ${body}
    });
  `});
  const boundSet = "f.setAchievementProgressTally(event.eventSourceEntity, achievementSerial('probe.first'), 2n);";
  const request = {mapPath, graphs: [graph(first, boundSet)], achievementBindings};
  assert.deepEqual(write.schema.parse(request), request);
  assert.equal(write.schema.safeParse({...request, achievementBindings: {...achievementBindings, serials: [{key: 'probe.first', serial: '2'}]}}).success, false);
  const before = savedGils(workspace);
  const negatives = [
    [{...request, mapPath: fixture}, 'PATH_OUTSIDE_ROOTS'],
    [{...request, achievementBindings: {...achievementBindings, sourceSha256: '0'.repeat(64)}}, 'ACHIEVEMENT_SOURCE_CHANGED'],
    [{...request, achievementBindings: {...achievementBindings, levelIdentity: '1073742707'}}, 'ACHIEVEMENT_LEVEL_MISMATCH'],
    [{...request, graphs: [request.graphs[0], graph(first, boundSet.replace('2n', '3n'))]}, 'ACHIEVEMENT_BINDING_DUPLICATE_GRAPH'],
    [{...request, graphs: [graph(first, boundSet.replace('probe.first', 'missing'))]}, 'ACHIEVEMENT_BINDING_UNKNOWN_KEY'],
    [{...request, graphs: [graph(first, "f.setAchievementProgressTally(event.eventSourceEntity, event.uiControlGroupIndex, 2n);")]},
      'ACHIEVEMENT_BINDING_DIRECT_KEY_REQUIRED'],
  ];
  for (const [args, code] of negatives) {
    const rejected = await invokeTool(write, args);
    assert.equal(rejected.isError, true, JSON.stringify(rejected.structuredContent));
    assert.equal(rejected.structuredContent.error?.code, code, JSON.stringify(rejected.structuredContent));
    assert.deepEqual(savedGils(workspace), before, code);
  }

  const invalid = graph(second, boundSet + " const impossible: number = 'type error';");
  const rejected = await invokeTool(write, {...request, graphs: [request.graphs[0], invalid]});
  assert.equal(rejected.isError, true, JSON.stringify(rejected.structuredContent));
  assert.equal(rejected.structuredContent.error?.code, 'ACHIEVEMENT_GRAPH_BUILD_FAILED', JSON.stringify(rejected.structuredContent));
  assert.match(JSON.stringify(rejected.structuredContent.error.details), /TS2322/);
  assert.deepEqual(savedGils(workspace), before, 'failed batch produced a GIL');
  assert.deepEqual(fs.readFileSync(mapPath), source);

  const plain = graph(second, "f.printString('ordinary typed graph');");
  const accepted = await invokeTool(write, {...request, graphs: [request.graphs[0], plain]});
  assert.equal(accepted.isError, undefined, JSON.stringify(accepted.structuredContent));
  const result = accepted.structuredContent;
  assert.deepEqual(result.written?.map(graph => graph.graphId), [first.graphId, second.graphId]);
  assert.notEqual(result.mapPath, mapPath);
  assert.deepEqual(result.achievementBindings, {...achievementBindings, sourceSha256: sha(fs.readFileSync(result.mapPath))});
  const verification = result.achievementBindingVerification;
  assert.equal(verification.sourceSha256, achievementBindings.sourceSha256);
  assert.equal(verification.outputSha256, result.achievementBindings.sourceSha256);
  assert.equal(verification.officialImport, 'unknown');
  assert.equal(verification.runtime, 'unknown');
  assert.deepEqual(verification.graphs.map(graph => [graph.graphId, graph.nodes.map(node => [node.nodeId, node.serial])]),
    [[first.graphId, [[645, 2]]], [second.graphId, []]]);
  assert.deepEqual(fs.readFileSync(mapPath), source);

  await t.test('rejects an input change after successful compilation before publishing', async () => {
    const after = savedGils(workspace);
    const compileTogether = service.compileTogether.bind(service);
    service.compileTogether = async (...args) => {
      const compiled = await compileTogether(...args);
      fs.appendFileSync(mapPath, Buffer.from([0]));
      return compiled;
    };
    try {
      const stale = await invokeTool(write, request);
      assert.equal(stale.isError, true, JSON.stringify(stale.structuredContent));
      assert.equal(stale.structuredContent.error?.code, 'ACHIEVEMENT_GRAPH_TARGET_CHANGED', JSON.stringify(stale.structuredContent));
      assert.deepEqual(savedGils(workspace), after);
    } finally {
      fs.writeFileSync(mapPath, source);
    }
  });
});
