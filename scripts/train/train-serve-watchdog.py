#!/usr/bin/env python3
"""Bound one assigned train tick; keep the queue and assignment intact on stall."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--stall-sec', type=float, required=True)
    parser.add_argument('--assignment', type=Path, required=True)
    parser.add_argument('--queue', type=Path, required=True)
    parser.add_argument('--memory', type=Path, required=True)
    parser.add_argument('--base', required=True)
    parser.add_argument('--run-id', required=True)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if args.stall_sec <= 0 or not command:
        parser.error('stall-sec must be positive and a command is required')
    assignment = json.loads(args.assignment.read_text(encoding='utf-8'))
    queue_before = args.queue.read_bytes()
    # Read the arbiter before each child. Exit through the retry path so the pending
    # assignment is restored by the caller, just as it is after a stalled child.
    source = Path(__file__).resolve().parents[2]
    try:
        probe = subprocess.run(
            ['bun', str(source / 'src/land-graph/train/serve-fence.ts')],
            check=True, capture_output=True, text=True, timeout=args.stall_sec,
        )
        lease = json.loads(probe.stdout)
        if not isinstance(lease, dict) or lease.get('run') is not True:
            print(f'train.serve-fenced run={args.run_id} lease={probe.stdout.strip()}', file=sys.stderr)
            return 75
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        print(f'train.serve-fenced run={args.run_id} lease-unavailable: {error}', file=sys.stderr)
        return 75
    child = subprocess.Popen(command, start_new_session=True)
    try:
        return child.wait(timeout=args.stall_sec)
    except subprocess.TimeoutExpired:
        # Record before waiting for termination so the stall is visible at its deadline.
        payload = json.dumps({
            'stall_sec': args.stall_sec,
            'queue_lines_before': len(queue_before.splitlines()),
            'queue_lines_after': len(args.queue.read_bytes().splitlines()),
            'assignment': str(args.assignment),
            'command': command[0],
        })
        try:
            for pr, head in assignment['heads'].items():
                subprocess.run([
                    sys.executable, str(args.memory), 'append', '--source', 'train',
                    '--event-type', 'train.serve-stall', '--pr', str(pr),
                    '--head', str(head), '--base', args.base, '--run-id', args.run_id,
                    '--status', 'stalled', '--data', payload,
                ], check=True, timeout=5)
        except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            print(f'train.serve-stall memory append failed: {error}', file=sys.stderr)
        finally:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
        return 75


if __name__ == '__main__':
    sys.exit(main())
