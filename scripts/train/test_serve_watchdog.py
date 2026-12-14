#!/usr/bin/env python3
"""Isolated worker simulation: an await that never resolves must not eat the queue."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest


SOURCE = Path(__file__).resolve().parent


class TrainServeStallSim(unittest.TestCase):
    def test_never_ending_await_preserves_queue_and_exits_75(self):
        self.run_worker(holder=True)

    def test_non_holder_leaves_assignment_pending_and_never_starts_child(self):
        self.run_worker(holder=False)

    def run_worker(self, holder):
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
                   'TRAIN_WORKER_MODE': '1', 'TRAIN_SERVE_STALL_SEC': '1',
                   'TRAIN_MEMORY_PATH': str(op / 'train-memory.jsonl')}
            fence = root / 'source/src/land-graph/train/serve-fence.ts'
            fence.parent.mkdir(parents=True)
            fence.write_text(f'console.log({json.dumps(json.dumps({"run": holder}))});\n', encoding='utf-8')
            started = time.monotonic()
            result = subprocess.run(['zsh', str(source / 'train-auto-loop.sh')],
                                    env=env, capture_output=True, text=True, timeout=8)
            elapsed = time.monotonic() - started
            self.assertEqual(result.returncode, 75, result.stdout + result.stderr)
            self.assertLess(elapsed, 4, 'stall deadline should not wait on the infinite await')
            self.assertEqual(queue.read_bytes(), original_queue)
            self.assertTrue(assignment.exists(), 'stalled assignment must be retryable after restart')
            self.assertFalse(Path(str(assignment) + '.running').exists())
            self.assertEqual((home / 'train-started').exists(), holder)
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
