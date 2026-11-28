import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {ROOT} from '../../src/core.mjs';
import {launchRunner, playtestStatus, startPlaytest} from '../../src/playtest.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';

test('playtest_start validates UTC and refuses an expired deadline before candidate work', async () => {
  const service = {get workspace() {throw new Error('Workspace was touched');}};
  const tool = toolRegistry(service).find(def => def.name === 'playtest_start');
  const inputDeadlineUtc = '2000-01-01T00:00:00.000Z';
  assert.equal(tool.schema.parse({inputDeadlineUtc}).inputDeadlineUtc, inputDeadlineUtc);
  assert.equal(tool.schema.parse({}).inputDeadlineUtc, undefined);
  for (const invalid of ['tomorrow', '2027-02-30T12:00:00Z', '2027-04-10T12:00:00+08:00']) {
    assert.equal(tool.schema.safeParse({inputDeadlineUtc: invalid}).success, false);
  }
  const result = await invokeTool(tool, {inputDeadlineUtc, mapPath: 'missing.gil', trackPlayer: 0.5});
  assert.equal(result.structuredContent.error.code, 'PLAYTEST_INPUT_DEADLINE_EXPIRED');
  assert.throws(() => startPlaytest({inputDeadlineUtc}, undefined), {code: 'PLAYTEST_INPUT_DEADLINE_EXPIRED'});
});

test('the launcher rechecks an expiry that passes while staging the run',
  {skip: process.platform !== 'win32'}, t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-deadline-launch-'));
    const note = path.join(workspace, 'desktop.json');
    const inputs = {
      MILIASTRA_DESKTOP_NOTE: note,
      MILIASTRA_PLAYTEST_PYTHON: path.join(workspace, 'missing-interpreter.exe'),
    };
    const previous = Object.fromEntries(Object.keys(inputs).map(name => [name, process.env[name]]));
    Object.assign(process.env, inputs);
    t.after(() => {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      fs.rmSync(workspace, {recursive: true, force: true});
    });
    const inputDeadlineUtc = '2030-01-01T00:00:10Z';
    const deadline = Date.parse(inputDeadlineUtc);
    const runRoot = path.join(workspace, 'playtests');
    t.mock.method(Date, 'now', () => fs.existsSync(runRoot) ? deadline : deadline - 1);
    assert.throws(() => launchRunner({inputDeadlineUtc}, workspace, 1, ''), {code: 'PLAYTEST_INPUT_DEADLINE_EXPIRED'});
    assert.equal(fs.existsSync(note), false);
  });

test('runner blocks focus, upload/import and runtime input and releases only accepted downs', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-deadline-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const python = process.env.MILIASTRA_PLAYTEST_PYTHON || process.env.MILIASTRA_PYTHON || 'python';
  const result = spawnSync(python, ['-B', 'tests/host/fixtures/playtest_input_deadline.py', workspace], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const status = playtestStatus({runId: 'runtime', includeScreenshots: false}, workspace).structuredContent;
  assert.equal(status.state, 'failed');
  assert.equal(status.errorCode, 'PLAYTEST_INPUT_DEADLINE_EXPIRED');
  assert.equal(status.inputDeadlineUtc, '2030-01-01T00:00:10Z');
  assert.equal(status.unreleasedInputs, 0);
  assert.ok(!status.steps.some(step => step.step === 'left-playtest'));
});
