import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {ROOT, Service} from '../../src/core.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';
import {nativeSaveConfigFixture} from '../fixtures/native-save-config.mjs';

test('the native-save upgrade tool guards both inputs and compares only the pinned revisions', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-save-upgrade-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const bytes = nativeSaveConfigFixture({
    editorVersion: 'CNRELWin7.2.0', readableTemplate: true, integerStructure: true, boundTemplate: true,
  });
  const levelIdentity = '1073742001';
  const sourceSha256 = sha(bytes);
  const previous = {mapPath: path.join(workspace, 'previous.gil'), sourceSha256};
  const candidate = {mapPath: path.join(workspace, 'candidate.gil'), sourceSha256};
  for (const input of [previous, candidate]) fs.writeFileSync(input.mapPath, bytes);
  const args = {previous, candidate, levelIdentity};
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tool = toolRegistry(service).find(definition => definition.name === 'scene_compare_native_save_upgrade');
  assert.equal(tool?.readOnly, true);
  assert.deepEqual(tool.schema.parse(args), args);
  assert.equal(tool.schema.safeParse({...args, outputName: 'not-supported'}).success, false);
  const outside = path.join(ROOT, 'tests', 'fixtures', 'editor-2026-11-18-terrain-sample.gil');
  for (const role of ['previous', 'candidate']) {
    const unauthorized = await invokeTool(tool, {...args, [role]: {...args[role], mapPath: outside}});
    assert.equal(unauthorized.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS', role);
    const stale = await invokeTool(tool, {...args, [role]: {...args[role], sourceSha256: '0'.repeat(64)}});
    assert.equal(stale.structuredContent.error.code, 'NATIVE_SAVE_UPGRADE_SOURCE_CHANGED', role);
  }
  const mismatch = await invokeTool(tool, {...args, levelIdentity: '1073742002'});
  assert.equal(mismatch.structuredContent.error.code, 'NATIVE_SAVE_UPGRADE_LEVEL_MISMATCH');
  const reply = await invokeTool(tool, args);
  assert.equal(reply.isError, undefined, JSON.stringify(reply.structuredContent));
  assert.equal(reply.structuredContent.status, 'unchanged');
  for (const field of ['officialImport', 'runtime', 'persistence', 'capacity']) {
    assert.equal(reply.structuredContent.verification[field], 'unknown', field);
  }
  assert.deepEqual(fs.readdirSync(workspace).sort(), ['candidate.gil', 'previous.gil']);
  for (const input of [previous, candidate]) assert.deepEqual(fs.readFileSync(input.mapPath), bytes);
});
