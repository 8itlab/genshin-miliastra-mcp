import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {ROOT} from '../../src/core.mjs';
import {playtestStatus} from '../../src/playtest.mjs';
import {toolRegistry} from '../../src/tool-registry.mjs';

test('playtest_start exposes the optional settings evidence flag', () => {
  const tool = toolRegistry(null).find(item => item.name === 'playtest_start');
  assert.equal(tool.schema.parse({capturePlaytestSettings: true}).capturePlaytestSettings, true);
  assert.equal(tool.schema.parse({}).capturePlaytestSettings, undefined);
  assert.equal(tool.schema.safeParse({capturePlaytestSettings: 'true'}).success, false);
});

test('playtest_status returns settings evidence independently of gameplay timing and image inclusion', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-settings-status-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const runId = '11111111-1111-4111-8111-111111111111', runDir = path.join(workspace, 'playtests', runId);
  fs.mkdirSync(runDir, {recursive: true});
  const png = path.join(runDir, 'playtest-settings.png');
  const pngBytes = Buffer.from('89504e470d0a1a0a', 'hex');
  fs.writeFileSync(png, pngBytes);
  const gameplay = Array.from({length: 10}, (_, playSeconds) => {
    const file = path.join(runDir, `game-${playSeconds}.jpg`);
    fs.writeFileSync(file, Buffer.from('ffd8ffd9', 'hex'));
    return {file, label: `game-${playSeconds}`, playSeconds};
  });
  const evidence = {status: 'captured', file: 'playtest-settings.png', wallTime: 999, width: 1920, height: 1080};
  const write = (state, result, screenshots) => fs.writeFileSync(path.join(runDir, 'status.json'),
    JSON.stringify({state, startedAt: 998, updatedAt: 1000, steps: [], result, screenshots}));
  const setting = {file: png, label: 'playtest-settings', wallTime: 999};
  write('succeeded', {playtestSettingsEvidence: evidence}, [setting, ...gameplay]);
  const withImages = playtestStatus({runId}, workspace);
  assert.deepEqual(withImages.structuredContent.playtestSettingsEvidence, evidence);
  assert.equal(withImages.structuredContent.screenshots.find(s => s.label === setting.label).playSeconds, undefined);
  assert.equal(withImages.structuredContent.imagesShown.length, 8);
  assert.equal(withImages.structuredContent.imagesShown[0], 'playtest-settings');
  assert.deepEqual(withImages.content.find(c => c.type === 'image' && c.mimeType === 'image/png'),
    {type: 'image', mimeType: 'image/png', data: pngBytes.toString('base64')});
  const withFilter = playtestStatus({runId, screenshotsFrom: 5, screenshotsTo: 5}, workspace);
  assert.deepEqual(withFilter.structuredContent.imagesShown, ['playtest-settings', 5]);
  const withoutImages = playtestStatus({runId, includeScreenshots: false}, workspace);
  assert.deepEqual(withoutImages.structuredContent.playtestSettingsEvidence, evidence);
  assert.equal(withoutImages.content.filter(c => c.type === 'image').length, 0);
  write('running', {playtestSettingsEvidence: evidence}, [setting]);
  assert.deepEqual(playtestStatus({runId, includeScreenshots: false}, workspace).structuredContent.playtestSettingsEvidence, evidence);

  const unavailable = {status: 'unavailable', reason: 'start-not-confirmed'};
  write('failed', {playtestSettingsEvidence: unavailable}, []);
  const failed = playtestStatus({runId, includeScreenshots: false}, workspace);
  assert.deepEqual(failed.structuredContent.playtestSettingsEvidence, unavailable);
  assert.deepEqual(failed.structuredContent.imagesShown, []);
  write('succeeded', {playtestSettingsEvidence: evidence}, [setting]);
  fs.unlinkSync(png);
  const missingImage = playtestStatus({runId, includeScreenshots: false}, workspace);
  assert.deepEqual(missingImage.structuredContent.playtestSettingsEvidence, {status: 'unavailable', reason: 'capture-file-unverified'});
  write('succeeded', {}, gameplay);
  const legacy = playtestStatus({runId}, workspace);
  assert.equal(legacy.structuredContent.playtestSettingsEvidence, undefined);
  assert.deepEqual(legacy.structuredContent.imagesShown, [0, 1, 3, 4, 5, 6, 8, 9]);
  assert.equal(legacy.content.filter(c => c.type === 'image' && c.mimeType === 'image/jpeg').length, 8);
});

test('playtest_status never reads an unverified settings asset through its failed-run fallback', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-settings-links-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const runId = '11111111-1111-4111-8111-111111111111', runDir = path.join(workspace, 'playtests', runId);
  const outside = path.join(workspace, 'outside');
  fs.mkdirSync(runDir, {recursive: true});
  fs.mkdirSync(outside);
  const exported = path.join(outside, 'playtest-settings.png'), expected = path.join(runDir, 'playtest-settings.png');
  const marker = Buffer.from('outside-test-marker');
  const evidence = {status: 'captured', file: 'playtest-settings.png', wallTime: 1, width: 1920, height: 1080};
  fs.writeFileSync(exported, marker);
  const reject = (statusPath, screenshotPath, label = 'playtest-settings') => {
    fs.writeFileSync(statusPath, JSON.stringify({state: 'failed', startedAt: 0, updatedAt: 1, steps: [],
      result: {playtestSettingsEvidence: evidence}, screenshots: [{file: screenshotPath, label, wallTime: 1}]}));
    for (const includeScreenshots of [true, false]) {
      const result = playtestStatus({runId, includeScreenshots}, workspace);
      assert.equal(result.structuredContent.playtestSettingsEvidence.status, 'unavailable');
      assert.deepEqual(result.structuredContent.screenshots, []);
      assert.deepEqual(result.structuredContent.imagesShown, []);
      assert.equal(result.content.some(block => block.type === 'image'), false);
    }
  };
  const statusPath = path.join(runDir, 'status.json');
  reject(statusPath, exported);
  reject(statusPath, exported, 'ordinary-label-with-reserved-filename');
  try {
    fs.symlinkSync(exported, expected, 'file');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
  }
  if (fs.existsSync(expected)) {
    reject(statusPath, expected);
    fs.unlinkSync(expected);
  }
  fs.linkSync(exported, expected);
  reject(statusPath, expected);
  fs.unlinkSync(expected);
  fs.unlinkSync(statusPath);
  fs.rmdirSync(runDir);
  fs.symlinkSync(outside, runDir, process.platform === 'win32' ? 'junction' : 'dir');
  reject(path.join(outside, 'status.json'), expected);
  assert.deepEqual(fs.readFileSync(exported), marker);
});

test('runner retains original settings pixels before clicking start and stops on an unverified window',
  {skip: process.platform !== 'win32'}, t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-settings-runner-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const python = process.env.MILIASTRA_PLAYTEST_PYTHON || process.env.MILIASTRA_PYTHON || 'python';
  const result = spawnSync(python, ['-B', '-c', `
import sys
from os import link
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, 'src')
sys.modules['PIL'] = SimpleNamespace(ImageGrab=None)
import playtest_runner as runner

class StopAtClick(Exception):
    pass

class Frame:
    size = (1920, 1080)
    width, height = size

    def __init__(self, variant, clicks):
        self.variant, self.clicks = variant, clicks

    def convert(self, mode):
        assert mode == 'RGB'
        return self

    def save(self, stream, *args, **kwargs):
        if self.variant == 'write-error':
            raise OSError('test error')
        assert not self.clicks or self.clicks == [(9, 9)]
        stream.write(b'native resolution frame')

window = {'hwnd': 111, 'pid': 11, 'rect': (0, 0, 1920, 1080), 'minimized': False}
old_hit = {'x': 70, 'y': 80}
new_hit = {'text': '开始游戏', 'x': 40, 'y': 50}
for variant in ('legacy', 'normal', 'upload-first', 'focus-lost', 'moved', 'anchor-missing', 'anchor-ambiguous',
                'read-error', 'write-error', 'preexisting-file', 'preexisting-link', 'occluded-before-save'):
    def verify(temp):
        run = runner.Run({'runDir': str(temp), **({} if variant == 'legacy' else {'capturePlaytestSettings': True})})
        if variant == 'preexisting-file':
            (temp / 'playtest-settings.png').write_bytes(b'original')
        protected = temp.parent / 'protected-link-source'
        if variant == 'preexisting-link':
            protected.write_bytes(b'protected')
            link(protected, temp / 'playtest-settings.png')
        clicks = []
        run.logs = Mock(return_value={})
        run.open_level_menu = Mock()
        run.click_text = Mock()
        run.focus = Mock(side_effect=AssertionError('Settings capture must not focus'))
        run.wait_text = Mock(side_effect=[('直接上传', {'x': 9, 'y': 9}), ('开始游戏', old_hit)]
            if variant == 'upload-first' else [('开始游戏', old_hit)])
        run.window = Mock(side_effect=[window, {**window, 'rect': (10, 0, 1920, 1080)}] if variant == 'moved' else None,
                          return_value=window)
        frame = Frame(variant, clicks)
        run.grab = Mock(return_value=frame, side_effect=OSError('read failed') if variant == 'read-error' else None)
        hits = {'anchor-missing': [], 'anchor-ambiguous': [new_hit, {'text': '开始游戏', 'x': 41, 'y': 51}]}
        run.read_rect = Mock(return_value=hits.get(variant, [new_hit]))
        def click(x, y, before_down=None):
            if before_down:
                before_down()
            clicks.append((x, y))
            if (x, y) != (9, 9):
                raise StopAtClick()
        run.click = click
        def position(pointer):
            pointer._obj.x, pointer._obj.y = 40, 50
            return True
        with patch.object(runner.user, 'GetForegroundWindow', return_value=999 if variant == 'focus-lost' else 111), \
             patch.object(runner.user, 'GetCursorPos', side_effect=position), \
             patch.object(runner.user, 'WindowFromPoint', return_value=999 if variant == 'occluded-before-save' else 111), \
             patch.object(runner.user, 'GetAncestor', side_effect=lambda hwnd, kind: hwnd):
            try:
                run.play()
            except (StopAtClick, runner.Failed):
                pass
        evidence = run.result.get('playtestSettingsEvidence')
        if variant == 'legacy':
            assert evidence is None and clicks == [(70, 80)], (variant, evidence, clicks)
            run.grab.assert_not_called()
        elif variant in ('focus-lost', 'moved', 'anchor-missing', 'anchor-ambiguous', 'read-error', 'occluded-before-save'):
            assert evidence['status'] == 'unavailable' and not clicks, (variant, evidence, clicks)
            assert not run.shots
            assert not (temp / 'playtest-settings.png').exists()
        else:
            expected_clicks = [(9, 9), (40, 50)] if variant == 'upload-first' else [(40, 50)]
            assert clicks == expected_clicks, (variant, clicks)
            if variant in ('write-error', 'preexisting-file', 'preexisting-link'):
                assert evidence == {'status': 'unavailable', 'reason': 'capture-write-failed'} and not run.shots
                if variant == 'preexisting-file':
                    assert (temp / 'playtest-settings.png').read_bytes() == b'original'
                if variant == 'preexisting-link':
                    assert protected.read_bytes() == b'protected'
            else:
                assert evidence['status'] == 'captured'
                assert set(evidence) == {'status', 'file', 'wallTime', 'width', 'height'}
                assert evidence['width'] == 1920 and evidence['height'] == 1080
                assert (Path(temp) / evidence['file']).read_bytes() == b'native resolution frame'
                assert 'playSeconds' not in run.shots[0]
                assert run.read_rect.call_args.kwargs['image'] is frame
        assert all(call.args == ('game',) for call in run.window.call_args_list)
    verify(Path(sys.argv[1]) / variant)

for variant in ('focus-after-move', 'point-occluded', 'pointer-moved'):
    run = runner.Run({'runDir': str(Path(sys.argv[1]) / variant), 'capturePlaytestSettings': True})
    flags = []
    run.logs = Mock(return_value={})
    run.open_level_menu = Mock()
    run.click_text = Mock()
    run.wait_text = Mock(return_value=('开始游戏', old_hit))
    run.window = Mock(return_value=window)
    run.grab = Mock(return_value=Frame(variant, []))
    run.read_rect = Mock(return_value=[new_hit])
    run._mouse = lambda flag, *args: flag
    def send(flag):
        flags.append(flag)
        if flag == 2:
            raise StopAtClick()
    run._send = send
    def get_cursor(pointer):
        pointer._obj.x, pointer._obj.y = (41, 100) if variant == 'pointer-moved' else (40, 50)
        return True
    with patch.object(runner.time, 'sleep'), \
         patch.object(runner.user, 'GetSystemMetrics', side_effect={76: 0, 77: 0, 78: 1920, 79: 1080}.__getitem__), \
         patch.object(runner.user, 'GetForegroundWindow', side_effect=lambda: 999 if flags and variant == 'focus-after-move' else 111), \
         patch.object(runner.user, 'GetCursorPos', side_effect=get_cursor), \
         patch.object(runner.user, 'WindowFromPoint', side_effect=lambda point: 999 if flags and variant == 'point-occluded' else 111), \
         patch.object(runner.user, 'GetAncestor', side_effect=lambda hwnd, kind: hwnd):
        try:
            run.play()
        except (StopAtClick, runner.Failed):
            pass
    assert flags == [0x8000 | 0x4000 | 1], (variant, flags)
    assert all(s['step'] != 'playtest-requested' for s in run.steps)
`, fs.realpathSync.native(workspace)], {cwd: ROOT, encoding: 'utf8', windowsHide: true});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
