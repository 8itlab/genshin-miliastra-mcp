import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ROOT} from '../../src/core.mjs';
import {nativeSaveConfigFixture} from '../fixtures/native-save-config.mjs';

const fixture = path.join(ROOT, 'knowledge/samples/gil/mhg6ak9g62oy_字典与结构体.gil');
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function callCli(workspace, env, tool, args) {
  const argsPath = path.join(workspace, 'cli-args.json');
  writeFileSync(argsPath, JSON.stringify(args));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts/dev/mcp_cli.mjs'), 'call', tool, argsPath], {
    env, encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  assert.ifError(cli.error);
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  return JSON.parse(cli.stdout).result;
}

test('MCP and CLI read save configuration and apply a single-slot template to a copy', async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'miliastra-save-config-'));
  const mapPath = path.join(workspace, 'official-structure-sample.gil');
  copyFileSync(fixture, mapPath);
  const before = sha256(mapPath);
  const client = new Client({name: 'native-save-config-test', version: '1.0.0'});
  const env = {...process.env, LOCALAPPDATA: workspace, MILIASTRA_WORKSPACE: workspace,
    MILIASTRA_SAVE_ROOTS: '[]', MILIASTRA_ALLOW_LIVE_WRITE: '0'};
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [path.join(ROOT, 'src/server.mjs')],
      env,
    }));
    const inspect = 'scene_inspect_save_config';
    const validate = 'scene_validate_save_config';
    const apply = 'scene_apply_save_config';
    const tools = (await client.listTools()).tools;
    for (const name of [inspect, validate]) {
      assert.equal(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint, true);
    }
    assert.equal(tools.find(tool => tool.name === apply)?.annotations?.readOnlyHint, false);
    const schema = tools.find(tool => tool.name === validate).inputSchema;
    const structure = schema.properties.expected.properties.structures.items.properties;
    for (const property of [structure.internalId, structure.fields.items.properties.memberId]) {
      const field = property.$ref ? property.$ref.slice(2).split('/').reduce((node, key) => node[key], schema) : property;
      assert.equal(field.type, 'integer');
    }
    const observation = await client.callTool({name: inspect, arguments: {mapPath}});
    assert.equal(observation.isError, undefined, JSON.stringify(observation.structuredContent));
    assert.equal(observation.structuredContent.templateStatus, 'absent');
    assert.equal(observation.structuredContent.evidence.fileSha256, before);
    assert.equal(observation.structuredContent.evidence.persistence, 'unknown');
    assert.deepEqual(observation.structuredContent.evidence.saveLibrary.sections[0].templateRecords, []);
    const absence = await client.callTool({name: validate, arguments: {mapPath, expected: {template: null}}});
    assert.equal(absence.structuredContent.status, 'verified');

    const expected = {structures: [{name: 'this-structure-does-not-exist'}]};
    const comparison = await client.callTool({name: validate, arguments: {mapPath, expected}});
    assert.equal(comparison.isError, undefined, JSON.stringify(comparison.structuredContent));
    assert.equal(comparison.structuredContent.status, 'mismatch');

    const syntheticPath = path.join(workspace, 'synthetic-readback.gil');
    const synthetic = nativeSaveConfigFixture({readableTemplate:true});
    writeFileSync(syntheticPath, synthetic);
    const identityArgs = {
      mapPath: syntheticPath, expected: {
        structures: [{name: 'TestRow', internalId: 13, fields: [
          {name: 'schema', type: '整数', memberId: 1}, {name: 'flag', type: '布尔值'},
          {name: 'label', type: '字符串'}, {name: 'samples', type: '整数列表'},
        ]}],
        template: {name: 'TestTemplate', templateId: 1073741825},
      },
    };
    const identityResult = await client.callTool({name: validate, arguments: identityArgs});
    assert.equal(identityResult.isError, undefined, JSON.stringify(identityResult.structuredContent));
    assert.equal(identityResult.structuredContent.status, 'verified');
    assert.equal(identityResult.structuredContent.templateStatus, 'observed');
    assert.deepEqual(identityResult.structuredContent.templates, [
      {name: 'TestTemplate', templateId: 1073741825, libraryRegistered: true, enabled: null, entries: null},
    ]);
    assert.equal(identityResult.structuredContent.evidence.saveLibrary.sections[0].templateRecords.length, 1);
    assert.deepEqual(callCli(workspace, env, validate, identityArgs), JSON.parse(JSON.stringify(identityResult.structuredContent)));
    assert.deepEqual(readFileSync(syntheticPath), synthetic);

    const switchSource = path.join(workspace, 'synthetic-observed-switch.gil');
    const switchBytes = nativeSaveConfigFixture({readableTemplate:true,editorVersion:'CNRELWin7.2.0',integerStructure:true});
    writeFileSync(switchSource, switchBytes);
    const switchArgs = {mapPath:switchSource,testCopyConfirmed:true,mapping:{sourceSha256:sha256(switchSource),levelIdentity:'1073742001'},
      template:{templateId:1073741825,enabled:false,entry:{structId:1077936131,outerLength:2}}};
    const updated = await client.callTool({name:apply,arguments:switchArgs});
    assert.equal(updated.isError, undefined, JSON.stringify(updated.structuredContent));
    assert.notEqual(updated.structuredContent.mapPath, switchSource);
    assert.equal(updated.structuredContent.templates[0].enabled, false);
    assert.deepEqual(updated.structuredContent.templates[0].entries, [{structure:'TestRow',structId:1077936131,outerLength:2}]);
    assert.equal(updated.structuredContent.verification.status, 'static-readback-verified');
    assert.equal(sha256(updated.structuredContent.mapPath), updated.structuredContent.outputSha256);
    assert.deepEqual(callCli(workspace, env, apply, switchArgs), JSON.parse(JSON.stringify(updated.structuredContent)));
    assert.deepEqual(readFileSync(switchSource), switchBytes);

    const outsideWorkspace = await client.callTool({name: validate, arguments: {mapPath: fixture, expected}});
    assert.equal(outsideWorkspace.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS');
    assert.equal(outsideWorkspace.isError, true);
    const outsideApply = await client.callTool({name:apply,arguments:{...switchArgs,mapPath:fixture}});
    assert.equal(outsideApply.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS');
    const invalidPath = await client.callTool({name: inspect, arguments: {mapPath: 2}});
    assert.equal(invalidPath.isError, true);
    assert.equal(sha256(mapPath), before);
  } finally {
    await client.close();
    rmSync(workspace, {recursive: true, force: true});
  }
});
