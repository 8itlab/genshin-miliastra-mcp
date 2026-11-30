import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ROOT} from '../../src/core.mjs';

const fixture = path.join(ROOT, 'knowledge/samples/gil/mh3id60oxiqw_信号.gil');
const expectedSha256 = '6334e0fdcefd9dc321f9e046e5a5689b44dc1e8f10b70cb0fd918168886a443b';
const editorFixture = path.join(ROOT, 'tests/fixtures/editor-2026-11-18-terrain-sample.gil');
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

async function withClient(run) {
  const workspace = mkdtempSync(path.join(tmpdir(), 'miliastra-achievements-'));
  const client = new Client({name: 'native-achievements-test', version: '1.0.0'});
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(ROOT, 'src/server.mjs')],
      env: {...process.env, MILIASTRA_WORKSPACE: workspace, MILIASTRA_SAVE_ROOTS: '[]', MILIASTRA_ALLOW_LIVE_WRITE: '0'},
    }));
    await run(client, workspace);
  } finally {
    await client.close();
    rmSync(workspace, {recursive: true, force: true});
  }
}

test('MCP inspects observed achievement configuration and guards input paths', () => withClient(async (client, workspace) => {
  const mapPath = path.join(workspace, 'official-signal-sample.gil');
  copyFileSync(fixture, mapPath);
  const name = 'scene_inspect_achievements';
  const tool = (await client.listTools()).tools.find(tool => tool.name === name);
  assert.equal(tool?.annotations?.readOnlyHint, true);
  const inspected = await client.callTool({name, arguments: {mapPath}});
  assert.equal(inspected.isError, undefined, JSON.stringify(inspected.structuredContent));
  const {sourceSha256, configuration, verification} = inspected.structuredContent;
  assert.equal(sourceSha256, expectedSha256);
  assert.equal(configuration.enabled, null);
  assert.equal(configuration.allowRoomSettlement, null);
  assert.equal(configuration.ordinary.find(entry => entry.name === '默认成就')?.serial, 2);
  assert.equal(verification.scope, 'offline-gil');

  const outsideWorkspace = await client.callTool({name, arguments: {mapPath: fixture}});
  assert.equal(outsideWorkspace.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS');
  assert.equal(outsideWorkspace.isError, true);
  const invalidPath = await client.callTool({name, arguments: {mapPath: 2}});
  assert.equal(invalidPath.isError, true);

  assert.equal(sha256(mapPath), expectedSha256);
}));

test('MCP updates an existing CN 7.2 achievement in a fresh GIL copy with live write disabled', () => withClient(async (client, workspace) => {
  const mapPath = path.join(workspace, 'editor-achievement-copy.gil');
  copyFileSync(editorFixture, mapPath);
  const sourceSha256 = 'c33a11a52a8cdc3878cf4ad89edfdfb6b1f2fd4a0ac502fda83308df9f3359b7';
  const name = 'scene_apply_achievements';
  const tool = (await client.listTools()).tools.find(tool => tool.name === name);
  assert.equal(tool?.annotations?.readOnlyHint, false);
  const args = {
    mapPath, testCopyConfirmed: true, outputName: 'updated-achievement',
    mapping: {sourceSha256, levelIdentity: '1073742706', configVersion: '1', serials: [{key: 'example', serial: 2}]},
    definitions: [{key: 'example', name: 'Updated achievement', threshold: 9, description: 'EXP desc'}],
  };
  const response = await client.callTool({name, arguments: args});
  assert.equal(response.isError, undefined, JSON.stringify(response.structuredContent));
  const updated = response.structuredContent;
  assert.notEqual(updated.mapPath, mapPath);
  assert.equal(path.dirname(updated.mapPath), path.join(realpathSync(workspace), 'scenes', 'saves'));
  assert.equal(updated.sourceSha256, sourceSha256);
  assert.equal(updated.outputSha256, sha256(updated.mapPath));
  assert.equal(updated.mapping.sourceSha256, updated.outputSha256);
  assert.equal(updated.verification.status, 'static-readback-verified');
  assert.equal(updated.verification.runtime, 'unknown');
  const readback = await client.callTool({name: 'scene_inspect_achievements', arguments: {mapPath: updated.mapPath}});
  assert.equal(readback.structuredContent.levelIdentity, '1073742706');
  assert.equal(readback.structuredContent.editorVersion, 'CNRELWin7.2.0');
  assert.equal(readback.structuredContent.configuration.enabled, false);
  assert.equal(readback.structuredContent.configuration.allowRoomSettlement, false);
  const observed = readback.structuredContent.configuration.ordinary.find(entry => entry.serial === 2);
  assert.equal(observed.name, 'Updated achievement');
  assert.equal(observed.threshold, 9);
  assert.equal(observed.description, 'EXP desc');

  const duplicate = await client.callTool({name, arguments: args});
  assert.equal(duplicate.structuredContent.outputSha256, updated.outputSha256);

  const outside = await client.callTool({name, arguments: {...args, mapPath: editorFixture}});
  assert.equal(outside.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS');
  assert.equal(sha256(mapPath), sourceSha256);
}));
