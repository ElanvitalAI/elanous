import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(sys.argv[1])
source = Path(sys.argv[2])
home = root / 'hq'
hand = root / 'hand'
os.environ['HOME'] = str(home)
os.environ['RES_INFLIGHT_DIR'] = str(root / 'inflight')
spec = importlib.util.spec_from_file_location('pregate_scene', source)
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
hq = Path(p.HOST_LEDGER_DEFAULT).parent / 'tools'
hand_tools = hand / hq.relative_to(home)
hq.mkdir(parents=True, exist_ok=True)
hand.mkdir(parents=True, exist_ok=True)
(hq / 'pregate.py').write_text('fixture pregate tool\n')
(hq / 'promise-check.py').write_text('fixture promise tool\n')
events = []
p.load_host_admission = lambda *_: (('fake-hand',), ('fake-hand',), {})
p.check_identity = lambda *args: None
p.resolve_pr_from_head = lambda head: 1
p.output = lambda argv: json.dumps({'state': 'OPEN', 'headRefName': 'scene', 'baseRefOid': 'b' * 40}) if 'gh' in argv else ''
p.promise_check = lambda *args: None
p.review_work_item = lambda *args: ''
p.self_review = lambda *args: {'status': 'RECORDED'}
p.sweep_dead_inflight = lambda *args: None
p.acquire_inflight_lock = lambda *args: lambda: None
p.raise_on_signals = lambda *args: None
class Guard:
    def __init__(self, *args): pass
    def note(self, *args): pass
    def finish(self): pass
    def settle(self): pass
p.LaneGuard = Guard
class StopDispatch(Exception): pass
def run(argv, **kwargs):
    if argv[0] == 'scp':
        events.append({'kind': 'copy', 'source': argv[1], 'destination': argv[2]})
        destination = hand / argv[2].split(':', 1)[1].lstrip('/')
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(argv[1], destination)
        return subprocess.CompletedProcess(argv, 0, '')
    if argv[0] == 'ssh':
        events.append({'kind': 'pregate-start', 'argv': argv})
        raise StopDispatch()
    raise RuntimeError('unexpected subprocess: ' + repr(argv))
p.subprocess.run = run
sys.argv = ['pregate.py', 'a' * 40, '--base', 'b' * 40, '--host', 'fake-hand', '--light', '--focused', 'test/example.test.ts']
with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
    try:
        p.main()
    except StopDispatch:
        pass
# Ask the real missing-tool branch to diagnose an absent adjacent promise-check.py.
remote = hand / 'missing' / 'pregate.py'
remote.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(source, remote)
remote_spec = importlib.util.spec_from_file_location('remote_pregate_scene', remote)
remote_module = importlib.util.module_from_spec(remote_spec)
remote_spec.loader.exec_module(remote_module)
output = io.StringIO()
error_text = ''
with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
    try:
        remote_module.promise_check(1, 'a' * 40)
    except Exception as error:
        error_text = str(error)
diagnostic = output.getvalue() + error_text
print(json.dumps({'events': events, 'diagnostic': diagnostic, 'handTools': str(hand_tools)}))
