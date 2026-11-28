import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ROOT} from '../../src/core.mjs';

const fixture = path.join(ROOT, 'knowledge/samples/gil/mhg6ak9g62oy_字典与结构体.gil');
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

test('MCP save inspection and validation respect the configured read root', async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'miliastra-save-config-'));
  const mapPath = path.join(workspace, 'official-structure-sample.gil');
  copyFileSync(fixture, mapPath);
  const before = sha256(mapPath);
  const client = new Client({name: 'native-save-config-test', version: '1.0.0'});
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(ROOT, 'src/server.mjs')],
      env: {...process.env, MILIASTRA_WORKSPACE: workspace, MILIASTRA_SAVE_ROOTS: '[]', MILIASTRA_ALLOW_LIVE_WRITE: '0'},
    }));
    const inspect = 'scene_inspect_save_config';
    const validate = 'scene_validate_save_config';
    const tools = (await client.listTools()).tools;
    for (const name of [inspect, validate]) {
      assert.equal(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint, true);
    }
    const observation = await client.callTool({name: inspect, arguments: {mapPath}});
    assert.equal(observation.isError, undefined, JSON.stringify(observation.structuredContent));
    assert.equal(observation.structuredContent.templateStatus, 'absent');
    assert.equal(observation.structuredContent.evidence.fileSha256, before);
    assert.equal(observation.structuredContent.evidence.persistence, 'unknown');
    const absence = await client.callTool({name: validate, arguments: {mapPath, expected: {template: null}}});
    assert.equal(absence.structuredContent.status, 'verified');

    const expected = {structures: [{name: 'this-structure-does-not-exist'}]};
    const comparison = await client.callTool({name: validate, arguments: {mapPath, expected}});
    assert.equal(comparison.isError, undefined, JSON.stringify(comparison.structuredContent));
    assert.equal(comparison.structuredContent.status, 'mismatch');

    const outsideWorkspace = await client.callTool({name: validate, arguments: {mapPath: fixture, expected}});
    assert.equal(outsideWorkspace.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS');
    assert.equal(outsideWorkspace.isError, true);
    const invalidPath = await client.callTool({name: inspect, arguments: {mapPath: 2}});
    assert.equal(invalidPath.isError, true);
    assert.equal(sha256(mapPath), before);
  } finally {
    await client.close();
    rmSync(workspace, {recursive: true, force: true});
  }
});
