import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Service} from '../../src/core.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';
import {nativeSaveConfigFixture} from '../fixtures/native-save-config.mjs';

test('MCP keeps capacity unknown for an unmeasured CN 7.2 single-slot configuration', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-save-capacity-'));
  t.after(() => fs.rmSync(workspace, {recursive:true, force:true}));
  const file = path.join(workspace, 'unmeasured.gil');
  const bytes = nativeSaveConfigFixture({
    readableTemplate:true, editorVersion:'CNRELWin7.2.0', integerStructure:true, boundTemplate:true, outerLength:2,
  });
  fs.writeFileSync(file, bytes);
  const service = new Service({workspace, saveRoots:[], allowLive:false});
  const tools = toolRegistry(service);
  const inspect = tools.find(tool => tool.name === 'scene_inspect_save_config');
  const validate = tools.find(tool => tool.name === 'scene_validate_save_config');
  assert.equal(inspect.readOnly, true);
  assert.equal(validate.readOnly, true);
  assert.deepEqual(Object.keys(inspect.shape), ['mapPath']);
  assert.deepEqual(Object.keys(validate.shape), ['mapPath','expected']);

  const unknown = {status:'unknown', documentedLimit:10000, observedUsage:null, unit:null};
  const observation = await invokeTool(inspect, {mapPath:file});
  const verified = await invokeTool(validate, {
    mapPath:file,
    expected:{template:{templateId:1073741825,name:'TestTemplate',enabled:true,entries:[
      {structure:'TestRow',structId:1077936131,outerLength:2},
    ]}},
  });
  assert.equal(observation.isError, undefined);
  assert.equal(verified.isError, undefined);
  assert.equal(verified.structuredContent.status, 'verified');
  assert.deepEqual(verified.structuredContent.capacity, unknown);
  assert.deepEqual(observation.structuredContent.capacity, unknown);
  assert.deepEqual(verified.structuredContent.configurationLimits, observation.structuredContent.configurationLimits);
  assert.equal(observation.structuredContent.configurationLimits.outerLength.observations[0].observed, 2);
  assert.equal(observation.structuredContent.evidence.persistence, 'unknown');

  const clientClaim = await invokeTool(inspect, {mapPath:file,observedUsage:84});
  assert.equal(clientClaim.isError, true);
  assert.deepEqual(fs.readdirSync(workspace), ['unmeasured.gil']);
  assert.deepEqual(fs.readFileSync(file), bytes);
});
