"""Exercise the runner with stubbed window and input APIs. Never loads the real USER32."""
import ctypes
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

WINDOW = {'hwnd': 5, 'minimized': False, 'rect': (0, 0, 900, 800)}
FAKE_USER = Mock()
ctypes.windll = SimpleNamespace(user32=FAKE_USER, kernel32=Mock(), shcore=Mock())
sys.modules['PIL'] = SimpleNamespace(ImageGrab=None)
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'src'))
import playtest_runner as runner

ROOT = Path(sys.argv[1])
ORIGIN = datetime(2030, 1, 1, tzinfo=timezone.utc).timestamp()
DEADLINE = '2030-01-01T00:00:10Z'
MOVE = 0x8000 | 0x4000 | 1


class Clock:
    wall = ORIGIN
    mono = 0

    def time(self):
        return self.wall

    def monotonic(self):
        return self.mono

    def sleep(self, seconds):
        self.wall += seconds
        self.mono += seconds

    def localtime(self):
        return time.localtime(self.wall)


def what(event):
    if event.type == 0:
        return ('mouse', event.u.mi.flags)
    key = event.u.ki
    return ('key', key.vk, key.flags)


def scenario(name, deadline=DEADLINE, **options):
    clock = Clock()
    backend = Mock()
    backend.GetForegroundWindow.return_value = 5
    backend.GetSystemMetrics.side_effect = {76: 0, 77: 0, 78: 900, 79: 800}.__getitem__
    backend.MapVirtualKeyW.side_effect = lambda vk, _: vk
    sent = []

    def send(count, sequence, _size):
        sent.extend(what(sequence[i]) for i in range(count))
        return count

    backend.SendInput.side_effect = send
    request = {'runDir': str(ROOT / 'playtests' / name), **options}
    if deadline is not None:
        request['inputDeadlineUtc'] = deadline
    with patch.object(runner, 'time', clock):
        run = runner.Run(request)
    run.monitors_on = Mock(return_value=1)
    run.window = Mock(return_value=WINDOW)
    run.subscribe_log = Mock()
    run.logs = Mock(return_value={})
    run.shot = Mock()
    run.open_level_menu = Mock()
    run.read = Mock(return_value=[{'text': '100/100'}])
    run.wait_text = Mock(side_effect=lambda kind, wanted, **_: (
        wanted if isinstance(wanted, str) else '开始游戏', {'x': 300, 'y': 300}))
    return run, clock, backend, sent, send


def execute(run, clock, backend):
    with patch.object(runner, 'user', backend), patch.object(runner, 'time', clock):
        run.run()
    return json.loads((run.dir / 'status.json').read_text(encoding='utf-8'))


run, clock, backend, sent, _ = scenario('startup', deadline='2029-12-31T23:59:00Z')
run.play = Mock()
status = execute(run, clock, backend)
assert status['state'] == 'failed'
run.monitors_on.assert_not_called()
run.play.assert_not_called()
assert not sent and not backend.mock_calls

run, clock, backend, sent, _ = scenario('focus')
run.play = lambda: run.focus('game')
backend.GetForegroundWindow.return_value = 4
backend.BringWindowToTop.side_effect = lambda *_: clock.sleep(10)
status = execute(run, clock, backend)
assert status['state'] == 'failed'
assert backend.SetForegroundWindow.call_count == 1, backend.mock_calls
assert [call.args[-1] for call in backend.AttachThreadInput.call_args_list] == [True, False]
assert not sent

run, clock, backend, sent, send = scenario('upload')
run.wait_text.side_effect = lambda kind, wanted, **_: (
    wanted if isinstance(wanted, str) else '直接上传', {'x': 300, 'y': 300})


def after_upload_hover(count, sequence, size):
    written = send(count, sequence, size)
    if sent == [('mouse', MOVE), ('mouse', 2), ('mouse', 4), ('mouse', MOVE)]:
        clock.sleep(10)
    return written


backend.SendInput.side_effect = after_upload_hover
status = execute(run, clock, backend)
assert status['state'] == 'failed', status
assert sent == [('mouse', MOVE), ('mouse', 2), ('mouse', 4), ('mouse', MOVE)], sent
assert [call.args[1] for call in run.wait_text.call_args_list] == ['试玩', ['直接上传', '开始游戏', '校验失败']]

map_path = ROOT / 'candidate.gil'
map_path.write_bytes(b'offline candidate')
run, clock, backend, sent, send = scenario('import', mapPath=str(map_path))
run.leave_editor = Mock()
run.open_save_list = Mock()
run.maps = Mock(return_value={})


def expire_after_first_unicode_down(count, sequence, size):
    written = send(count, sequence, size)
    if what(sequence[0]) == ('key', 0, 4):
        clock.sleep(10)
    return written


backend.SendInput.side_effect = expire_after_first_unicode_down
status = execute(run, clock, backend)
assert status['state'] == 'failed'
assert sent == [('mouse', MOVE), ('mouse', 2), ('mouse', 4), ('key', 0, 4), ('key', 0, 6)], (status, sent)

run, clock, backend, sent, _ = scenario('runtime', inputs=[
    {'at': 0, 'key': 'W', 'holdMs': 30000},
    {'at': 0, 'click': [0.4, 0.4], 'holdMs': 30000},
])
status = execute(run, clock, backend)
assert status['state'] == 'failed'
assert sent == [
    ('mouse', MOVE), ('mouse', 2), ('mouse', 4),
    ('mouse', MOVE), ('mouse', 2), ('mouse', 4),
    ('key', ord('W'), 0), ('mouse', MOVE), ('mouse', 2),
    ('mouse', 4), ('key', ord('W'), 2),
], sent
assert clock.mono < 10.01, clock.mono

run, clock, backend, sent, _ = scenario('normal-left', deadline='2030-01-01T00:01:00Z', durationSeconds=1, inputs=[
    {'at': 0, 'key': 'W', 'holdMs': 30000},
    {'at': 0, 'click': [0.4, 0.4], 'holdMs': 30000},
])
run.wait_text.side_effect = [
    ('试玩', {'x': 300, 'y': 300}),
    ('开始游戏', {'x': 300, 'y': 300}),
    ('离开', {'x': 300, 'y': 300}),
]
status = execute(run, clock, backend)
assert status['state'] == 'succeeded', status
assert sent[6:12] == [
    ('key', ord('W'), 0), ('mouse', MOVE), ('mouse', 2),
    ('mouse', 4), ('key', ord('W'), 2), ('key', 0x1B, 0),
], sent

run, clock, backend, sent, _ = scenario('ordinary-failure')


def stop_during_hold():
    run.key_down('W')
    run._send(run._mouse(2))
    raise runner.Failed('mock unrelated failure')


run.play = stop_during_hold
status = execute(run, clock, backend)
assert status['error'] == 'mock unrelated failure', status
assert sent == [('key', ord('W'), 0), ('mouse', 2), ('mouse', 4), ('key', ord('W'), 2)], sent

run, clock, backend, sent, send = scenario('native-refusal')
attempted = []


def refuse_s_and_ctrl_up(count, sequence, size):
    assert count == 1
    event = what(sequence[0])
    attempted.append(event)
    if event in [('key', ord('S'), 0), ('key', 0x11, 2)]:
        return 0
    return send(count, sequence, size)


run.play = lambda: run.key('CTRL+S')
backend.SendInput.side_effect = refuse_s_and_ctrl_up
status = execute(run, clock, backend)
assert status['state'] == 'failed' and status['result']['unreleasedInputs'] == 1, status
assert attempted == [('key', 0x11, 0), ('key', ord('S'), 0), ('key', 0x11, 2)], attempted

temporary_gil = ROOT / 'test-previous-save.gil'
temporary_gil.write_bytes(b'previous')
note = ROOT / 'test-save-note.json'
note.write_text(json.dumps({'officialSave': str(temporary_gil), 'candidate': 'prior-test'}), encoding='utf-8')
run, clock, backend, sent, _ = scenario('rollback', mapPath=str(map_path), replaceSave=True)
run.leave_editor = Mock()
run.same_save_open = Mock(return_value=None)
run.last_save_note = Mock(return_value=note)


def expire_while_opening_replacement():
    assert temporary_gil.read_bytes() == b'offline candidate'
    clock.sleep(10)
    run.focus('game')


run.open_save_list = expire_while_opening_replacement
status = execute(run, clock, backend)
assert status['result']['errorCode'] == 'PLAYTEST_INPUT_DEADLINE_EXPIRED', status
assert temporary_gil.read_bytes() == b'previous'
assert not sent and not backend.SetForegroundWindow.called
run.leave_editor.assert_called_once()

lua_folder = ROOT / 'external_lua_file'
lua_folder.mkdir()
lua_file = lua_folder / 'fixture.lua'
lua_file.write_bytes(b'old')
run, clock, backend, sent, _ = scenario('live-lua', mapPath=str(map_path), replaceSave=True,
                                        luaLive=[{'file': 'fixture.lua', 'source': 'new'}])


def matched_save_after_expiry():
    run.result['officialSave'] = str(temporary_gil)
    clock.sleep(10)
    return temporary_gil


run.same_save_open = matched_save_after_expiry
status = execute(run, clock, backend)
assert status['result']['errorCode'] == 'PLAYTEST_INPUT_DEADLINE_EXPIRED', status
assert lua_file.read_bytes() == b'old' and not sent

run, clock, backend, sent, send = scenario('clock-rollback')


def during_game_bar(count, sequence, size):
    written = send(count, sequence, size)
    if not sent[-1][-1] & 2:
        clock.mono = 10
        clock.wall -= 3600
    return written


run.play = run.game_bar_record
backend.SendInput.side_effect = during_game_bar
status = execute(run, clock, backend)
assert status['state'] == 'failed'
assert sent == [('key', 0x5B, 0), ('key', 0x5B, 2)], sent
backend.keybd_event.assert_not_called()

run, clock, backend, sent, _ = scenario('legacy', deadline=None)
run.play = run.game_bar_record
status = execute(run, clock, backend)
assert status['state'] == 'succeeded'
assert not sent
assert [call.args for call in backend.keybd_event.call_args_list] == [
    (0x5B, 0, 0, 0), (0x12, 0, 0, 0), (0x52, 0, 0, 0),
    (0x52, 0, 2, 0), (0x12, 0, 2, 0), (0x5B, 0, 2, 0),
]
