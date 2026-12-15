#!/usr/bin/env python3
"""Isolated worker simulation: an await that never resolves must not eat the queue."""
from datetime import datetime, timezone
import json
import shlex
import sys
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import unittest


SOURCE = Path(__file__).resolve().parent


# Host hygiene (12-14 · spot Linux gate hosts ship no zsh): train-auto-loop.sh is a zsh script that only runs on HQ hosts, so
# a host without zsh cannot exercise it — skip there instead of failing every PR that touches serve-fence.test.ts.
@unittest.skipUnless(shutil.which("zsh"), "zsh not installed on this host (train-auto-loop.sh is a zsh script)")
class TrainServeStallSim(unittest.TestCase):
    def test_never_ending_await_preserves_queue_and_exits_75(self):
        self.run_worker(holder=True)

    def test_non_holder_leaves_assignment_pending_and_never_starts_child(self):
        self.run_worker(holder=False)

    def test_designated_child_is_stopped_at_drain_and_releases(self):
        self.run_worker(holder=True, designated=True)

    def test_paused_watchdog_child_cannot_write_after_takeover(self):
        self.run_worker(holder=True, designated=True, pause=True)

    def test_assigned_land_rechecks_admission_after_preflight_and_before_next_car(self):
        with tempfile.TemporaryDirectory(prefix='train-land-step-') as temp:
            root = Path(temp)
            expired = root / 'expired'
            effects = root / 'effects'
            bun = root / 'bun'
            bun.write_text(f'#!/bin/sh\ntest ! -e {shlex.quote(str(expired))}\n')
            bun.chmod(0o700)
            for tool in ('gh', 'git'):
                fake = root / tool
                fake.write_text(f'#!/bin/sh\nprintf "%s\\n" "$*" >> {shlex.quote(str(effects))}\n')
                fake.chmod(0o700)
            step = root / 'land'
            step.write_text(f'#!/bin/sh\ntouch {shlex.quote(str(expired))}\ngh pr merge 123\ngit push origin main\n')
            step.chmod(0o700)
            batch = SOURCE / 'legacy/train-batch-live.py'
            driver = (
                'import runpy, sys; '
                'batch = runpy.run_path(sys.argv[1]); '
                'batch["run_land_step"]([sys.argv[2]], timeout=12)'
            )
            env = {**os.environ, 'HOME': str(root), 'PATH': str(root) + os.pathsep + os.environ['PATH'],
                   'ELANOUS_TRAIN_FENCE_CLI': str(root / 'fence'), 'PYTHONDONTWRITEBYTECODE': '1'}
            for label in ('after preflight', 'next car'):
                with self.subTest(label=label):
                    ran = subprocess.run([sys.executable, '-c', driver, str(batch), str(step)], env=env,
                                         capture_output=True, text=True, timeout=15)
                    self.assertEqual(ran.returncode, 75, ran.stderr)
                    self.assertFalse(effects.exists())

    def run_worker(self, holder, designated=False, pause=False):
        with tempfile.TemporaryDirectory(prefix='train-serve-stall-') as temp:
            root = Path(temp)
            home = root / 'home'
            op = home / 'elanous-hq/seat-state/OP'
            assignments = op / 'train-manager/assignments'
            assignments.mkdir(parents=True)
            (op / 'train-artifacts').mkdir()
            source = root / 'source/scripts/train'
            (source / 'legacy').mkdir(parents=True)
            for name in ('train-auto-loop.sh', 'train-serve-watchdog.py'):
                shutil.copy2(SOURCE / name, source / name)
            shutil.copy2(SOURCE / 'legacy/train-memory.py', source / 'legacy/train-memory.py')
            (source / 'legacy/train-batch-live.py').write_text(
                'import asyncio\nfrom pathlib import Path\n'
                'Path.home().joinpath("train-started").touch()\n'
                'asyncio.run(asyncio.Event().wait())\n', encoding='utf-8'
            )
            (op / 'train-hosts.tsv').write_text('simhost\t1\t-\t-\t-\t-\t-\tyes\n', encoding='utf-8')
            head = 'b' * 40
            base = 'a' * 40
            queue = op / 'land-queue.tsv'
            original_queue = f'123\t{head}\n456\t{"c" * 40}\n'.encode()
            queue.write_bytes(original_queue)
            assignment = assignments / 'simhost-1.json'
            assignment.write_text(json.dumps({
                'stage': 'group', 'host': 'simhost', 'id': 1, 'runId': 1,
                'base': base, 'prs': ['123'], 'heads': {'123': head},
            }), encoding='utf-8')
            env = {**os.environ, 'HOME': str(home), 'HOST': 'simhost',
                   'TRAIN_SOURCE_ROOT': str(root / 'source'), 'TRAIN_LOOP_SNAPSHOT': '1',
                   'TRAIN_WORKER_MODE': '1', 'TRAIN_SERVE_STALL_SEC': '15' if pause else '6' if designated else '1',
                   'TRAIN_MEMORY_PATH': str(op / 'train-memory.jsonl')}
            fence = root / 'source/src/land-graph/train/serve-fence.ts'
            fence.parent.mkdir(parents=True)
            fence.write_text(f'console.log({json.dumps(json.dumps({"run": holder}))});\n', encoding='utf-8')
            if designated:
                if pause:
                    bin_dir = root / 'bin'
                    bin_dir.mkdir()
                    ssh = bin_dir / 'ssh'
                    ssh.write_text('#!/bin/bash\nexec bash -c "${@: -1}"\n')
                    ssh.chmod(0o700)
                    env['PATH'] = str(bin_dir) + os.pathsep + env['PATH']
                fence.unlink()
                fence.symlink_to(SOURCE.parents[1] / 'src/land-graph/train/serve-fence.ts')
                hq = home / '.elanous-hq'
                hq.mkdir()
                (hq / 'host').write_text('host-a\n')
                config = root / 'config'
                config.mkdir()
                (config / 'config.json').write_text(json.dumps({'hq': {'arbiter': 'local', 'standby': 'host-c'}}))
                policy = root / 'policy.yaml'
                policy.write_text('dr_drill: { designation_path: .elanous-hq/designation.json, grace_sec: 2, drain_margin_sec: 3 }')
                env.update(ELANOUS_CONFIG_DIR=str(config), ELANOUS_STATE_DIR=str(config),
                           ELANOUS_LAND_TRAIN_POLICY=str(policy))
                clock = int(time.time())
                expiry = datetime.fromtimestamp(clock + (10 if pause else 2), timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
                (hq / 'lease.json').write_text(json.dumps({
                    'holder': 'host-b', 'generation': 13, 'acquiredAt': clock, 'renewedAt': clock, 'ttlSeconds': 60,
                }))
                designation = {'drill_run_id': 'fixture', 'train_host': 'host-a', 'generation': 13, 'expires_at': expiry}
                (hq / 'designation.json').write_text(json.dumps(designation))
                (source / 'legacy/train-batch-live.py').write_text(
                    'import os, subprocess, time\nfrom pathlib import Path\n'
                    'home = Path.home()\n'
                    'home.joinpath("train-started").write_text(str(os.getpid()))\n'
                    'home.joinpath("watchdog-pid").write_text(str(os.getppid()))\n'
                    'while subprocess.run(["bun", os.environ["ELANOUS_TRAIN_FENCE_CLI"], "guard"],'
                    ' stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:\n'
                    '    time.sleep(0.1)\n'
                    'home.joinpath("expired-guard-denied").touch()\n'
                    'while True: time.sleep(1)\n',
                    encoding='utf-8')
            started = time.monotonic()
            command = ['zsh', str(source / 'train-auto-loop.sh')]
            if pause:
                with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as loop:
                    watchdog = home / 'watchdog-pid'
                    deadline = started + 9
                    while not (watchdog.exists() and (hq / 'designation.json.heartbeat').exists()):
                        if time.monotonic() >= deadline:
                            self.fail('worker failed to start and pulse before expiry')
                        time.sleep(0.02)
                    watchdog_pid = int(watchdog.read_text())
                    os.kill(watchdog_pid, signal.SIGSTOP)
                    try:
                        # The child stays alive while its supervisor cannot renew the heartbeat.
                        time.sleep(max(0, clock + 15 - time.time()))
                        (hq / 'host').write_text('host-b\n')
                        decision = subprocess.run(['bun', str(fence)], env=env, capture_output=True, text=True, check=True)
                        self.assertEqual(json.loads(decision.stdout)['reason'], 'dr-drill-termination-pending')
                        self.assertFalse(json.loads(decision.stdout)['run'])
                        self.assertTrue((hq / 'designation.json.stop-request').exists())
                        self.assertTrue((home / 'expired-guard-denied').exists())
                        os.kill(int((home / 'train-started').read_text()), 0)
                    finally:
                        (hq / 'host').write_text('host-a\n')
                        os.kill(watchdog_pid, signal.SIGCONT)
                    stdout, stderr = loop.communicate(timeout=4)
                    result = subprocess.CompletedProcess(command, loop.returncode, stdout, stderr)
            else:
                result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=8)
            elapsed = time.monotonic() - started
            self.assertEqual(result.returncode, 75, result.stdout + result.stderr)
            self.assertLess(elapsed, 20 if pause else 5 if designated else 4, 'worker must exit through the bounded retry path')
            self.assertEqual(queue.read_bytes(), original_queue)
            self.assertTrue(assignment.exists(), 'stalled assignment must be retryable after restart')
            self.assertFalse(Path(str(assignment) + '.running').exists())
            self.assertEqual((home / 'train-started').exists(), holder)
            if designated:
                heartbeat = json.loads((hq / 'designation.json.heartbeat').read_text())
                pid = int((home / 'train-started').read_text())
                self.assertEqual((heartbeat['drill_run_id'], heartbeat['generation'], heartbeat['pid']), ('fixture', 13, pid))
                self.assertTrue((home / 'expired-guard-denied').exists())
                with self.assertRaises(ProcessLookupError):
                    os.kill(pid, 0)
                released = hq / 'designation.json.release'
                if pause:
                    self.assertFalse(released.exists(), 'resumed watchdog wrote a stale release')
                    (hq / 'host').write_text('host-b\n')
                    probe = subprocess.run(['bun', str(fence)], env=env, capture_output=True, text=True, check=True)
                    self.assertEqual(json.loads(probe.stdout)['reason'], 'dr-drill-takeover-confirmed-killed')
                    self.assertTrue(json.loads(probe.stdout)['run'])
                    return
                self.assertEqual(json.loads(released.read_text()), designation)
                (hq / 'host').write_text('host-b\n')
                probe = subprocess.run(['bun', str(fence)], env=env, capture_output=True, text=True, check=True)
                self.assertEqual(json.loads(probe.stdout)['reason'], 'holder')
                return
            if not holder:
                self.assertFalse((op / 'train-memory.jsonl').exists())
                self.assertIn('train.serve-fenced', next((op / 'train-artifacts').glob('batch-*.log')).read_text())
                return
            rows = [json.loads(line) for line in (op / 'train-memory.jsonl').read_text().splitlines()]
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['eventType'], 'train.serve-stall')
            self.assertEqual(rows[0]['runId'], '1')
            self.assertEqual(rows[0]['queue_lines_before'], 2)
            self.assertEqual(rows[0]['queue_lines_after'], 2)


if __name__ == '__main__':
    unittest.main()
