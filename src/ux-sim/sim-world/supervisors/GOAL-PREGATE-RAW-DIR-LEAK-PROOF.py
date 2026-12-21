"""Synthetic host events at pregate.main, with real scratch, processes and receipts."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'seat-state/RES/tools'))
import pregate
from test_pregate_contract_scenes_worker import run_worker

policy = json.loads(sys.argv[1])
parent = Path(policy['root'])
event = sys.argv[2] if len(sys.argv) > 2 else None


def probe(cmd):
    assert cmd == ['hostname', '-s']
    scratch, = [p for p in parent.glob('res-a161-*') if (p / '.owner').is_file()
                and json.loads((p / '.owner').read_text())['runnerPid'] == os.getpid()]
    (scratch / 'install-home').mkdir()
    (scratch / 'focused.raw').write_text('evidence')
    child_tmp = subprocess.check_output([sys.executable, '-c', 'import os; print(os.environ["TMPDIR"])'], text=True)
    assert child_tmp.strip() == str(parent.parent / 'child-tmp')
    if event == 'crash':
        os.kill(os.getpid(), signal.SIGKILL)
    if event == 'cancel':
        os.kill(os.getpid(), signal.SIGTERM)
    if event == 'timeout':
        raise RuntimeError('PREGATE_TIMEOUT_focused')
    raise RuntimeError('focused_RED')


if event:
    pregate.output = probe
    sys.argv = ['pregate', '--worker', '--scratch-policy', sys.argv[1], '--host', 'sim-worker',
                '--head', 'a' * 40, '--base', 'b' * 40, '--self-review-json', '{}']
    sys.exit(pregate.main())


def launch(kind):
    result = subprocess.run([sys.executable, __file__, sys.argv[1], kind], capture_output=True, text=True,
                            env=dict(os.environ, RES_ADMITTED_HOSTS='sim-worker'), timeout=10)
    if kind == 'crash':
        assert result.returncode == -signal.SIGKILL, result.stderr
        return
    assert result.returncode == 1 and result.stdout, result.stderr
    summary = json.loads(result.stdout)
    proof = Path(summary['receipt'])
    receipt = json.loads(proof.read_text())
    assert pregate.digest(proof) == summary['receiptSha256']
    assert not Path(receipt['scratchDir']).exists(), 'worker left scratch after ' + kind
    assert (proof.parent / 'focused.raw').read_text() == 'evidence'
    assert not (proof.parent / 'install-home').exists()
    return receipt['failure']


def age(path):
    old = time.time() - (policy['hours'] + 1) * 3600
    for item in (path / '.owner', path):
        os.utime(item, (old, old))


mount = parent.parent / 'data'
(mount / 'tmp').mkdir(parents=True)
auto = dict(root='auto', mount=str(mount))
with patch.object(Path, 'is_mount', return_value=True):
    assert pregate.scratch_parent(auto) == (mount / 'tmp').resolve()
with patch.object(Path, 'is_mount', return_value=False), patch.object(Path, 'home', return_value=Path('/')):
    assert pregate.scratch_parent(auto) == Path('/tmp')
rc, green = run_worker('')
assert rc == 0 and green['status'] == 'LIGHT_PASS_NOT_FULL_GATE'
launch('crash')
dead, = parent.glob('res-a161-*')
assert launch('cancel') == 'WORKER_SIGNALLED_SIGTERM'
assert dead.exists(), 'fresh scratch swept'
age(dead)
active = parent / 'res-a161-aaaaaaaa'
active.mkdir()
owner = json.loads((dead / '.owner').read_text())
(active / '.owner').write_text(json.dumps(dict(owner, rawDir=str(active), runnerPid=os.getpid())))
age(active)
foreign = parent / 'res-a161-bbbbbbbb'
foreign.mkdir()
(foreign / '.owner').write_text(json.dumps(owner))
age(foreign)
link = parent / 'res-a161-cccccccc'
link.symlink_to(foreign)
assert launch('timeout') == 'PREGATE_TIMEOUT_focused'
assert not dead.exists(), 'stale crashed worker survived startup'
assert launch('red') == 'focused_RED'
assert active.exists() and foreign.exists() and link.is_symlink()
print('green red timeout cancel crash live foreign TMPDIR')
