import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {ROOT} from '../../src/core.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';

test('playtest_start accepts the current-save option and rejects pairing false with a candidate', async () => {
  const service = {get workspace() {throw new Error('Runner launch was attempted');}};
  const tool = toolRegistry(service).find(def => def.name === 'playtest_start');
  assert.equal(tool.schema.parse({allowReopenLatest: false}).allowReopenLatest, false);
  assert.equal(tool.schema.parse({}).allowReopenLatest, undefined);
  const rejected = await invokeTool(tool, {mapPath: 'candidate.gil', allowReopenLatest: false});
  assert.equal(rejected.structuredContent.error.code, 'INVALID_ARGUMENT');
  assert.match(rejected.structuredContent.error.message, /omit mapPath/);
});

test('current-save runner stops before reopening or playing when either log recovery needs a reopen',
  {skip: process.platform !== 'win32'}, () => {
  const python = process.env.MILIASTRA_PLAYTEST_PYTHON || process.env.MILIASTRA_PYTHON || 'python';
  const result = spawnSync(python, ['-B', '-c', `
import sys
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, 'src')
sys.modules['PIL'] = SimpleNamespace(ImageGrab=None)
import playtest_runner as runner

menu = {'x': 0, 'y': 0, 'box': (0, 0, 1, 1)}
card = {'x': 10, 'y': 10, 'text': 'last'}
edit = {'x': 10, 'y': 20, 'text': '编辑'}

for scenario in ('blank sandbox', 'blank log window', 'healthy'):
    for options in ({'allowReopenLatest': False}, {}, {'allowReopenLatest': True}):
        run = object.__new__(runner.Run)
        run.req = {'graphName': 'TestGraph', **options}
        run.result = {}
        run.monitors_on = Mock(return_value=1)
        run.window = Mock(return_value=True)
        run.focus = Mock()
        run.click = Mock()
        run.click_text = Mock()
        run.shot = Mock()
        run.step = Mock()
        run.save = Mock()
        run.play = Mock()
        run.leave_editor = Mock()
        run.open_save_list = Mock()
        run.wait_editor = Mock()
        run.tick_log_graph = Mock()
        run.sandbox_drawn = lambda: scenario != 'blank sandbox' or run.wait_editor.called
        run.wait_text = lambda kind, *args, **kwargs: (
            (False, None) if kind == 'log' and scenario == 'blank log window'
            and not run.wait_editor.called else (True, menu))
        run.read_rect = lambda *args: [menu]
        run.read = lambda kind, **kwargs: [card, edit] if kind == 'game' else []
        run.match = lambda items, *args, **kwargs: items[0]
        with patch.object(runner.time, 'sleep'):
            run.run()
        recovery_needed = scenario != 'healthy'
        if recovery_needed and options.get('allowReopenLatest') is False:
            assert run.state == 'failed', (scenario, run.state)
            assert '重新打开' in run.save.call_args.kwargs['error'], (scenario, run.save.call_args)
            assert run.step.call_args.args[0] == 'log-reopen-disallowed'
            run.leave_editor.assert_not_called()
            run.open_save_list.assert_not_called()
            run.wait_editor.assert_not_called()
            run.play.assert_not_called()
        else:
            assert run.state == 'succeeded', (scenario, run.save.call_args)
            assert run.leave_editor.call_count == int(recovery_needed)
            assert run.wait_editor.call_count == int(recovery_needed)
            run.play.assert_called_once()
`], {cwd: ROOT, encoding: 'utf8', windowsHide: true});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
