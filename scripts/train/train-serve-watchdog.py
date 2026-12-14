#!/usr/bin/env python3
"""Bound one assigned train tick; keep the queue and assignment intact on stall."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def read_json(path):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return None


def write_json(path, row):
    temp = path.with_name(f'{path.name}.{os.getpid()}.tmp')
    temp.write_text(json.dumps(row), encoding='utf-8')
    temp.replace(path)


def group_alive(pgid):
    # Signal zero checks the process group without sending a signal.
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def kill_group(pgid, sig):
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        pass


def active_group(path):
    active = read_json(Path(f'{path}.worker-group'))
    return active is not None and group_alive(active['pid'])


def probe_termination(path, identity):
    lock = path.with_suffix(path.suffix + '.worker.lock')
    lock.parent.mkdir(parents=True, exist_ok=True)
    with lock.open('a') as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            busy = False
        except BlockingIOError:
            busy = True
        # Check the group even after a watchdog crash released its own descriptor.
        if busy or active_group(path):
            write_json(Path(f'{path}.stop-request'), identity)
            return 'pending'
        return 'killed' if read_json(Path(f'{path}.stopped')) == identity else 'dead'


def assigned_child(path, command):
    # Inherit the worker lock and register the new session before admission or work.
    group = Path(f'{path}.worker-group')
    active = read_json(group)
    if active is not None and group_alive(active['pid']):
        sys.exit(75)
    write_json(group, {'pid': os.getpid()})
    os.execvp(command[0], command)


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
    fence = source / 'src/land-graph/train/serve-fence.ts'
    started = time.monotonic()

    def decision(*argv, timeout, env=None):
        probe = subprocess.run(['bun', str(fence), *argv], check=True,
                               capture_output=True, text=True, timeout=timeout, env=env)
        return json.loads(probe.stdout)

    try:
        lease = decision(timeout=args.stall_sec)
        if lease.get('run') is not True:
            print(f'train.serve-fenced run={args.run_id} lease={json.dumps(lease)}', file=sys.stderr)
            return 75
    except (OSError, subprocess.SubprocessError, ValueError, AttributeError) as error:
        print(f'train.serve-fenced run={args.run_id} lease-unavailable: {error}', file=sys.stderr)
        return 75
    designated = lease.get('drillDrainMs') is not None and lease.get('drill_run_id')
    env = {**os.environ, 'ELANOUS_TRAIN_DR_ADMISSION': json.dumps(lease),
           'ELANOUS_TRAIN_FENCE_CLI': str(fence)}
    command = ['sh', '-c', 'bun "$1" guard >/dev/null || exit 75; shift; exec "$@"',
               'train-worker', str(fence), *command]
    worker_lock = None
    if designated:
        drain_end = started + lease['drillDrainMs'] / 1000
        pulse_interval = lease['drillHeartbeatMs'] / 1000
        if drain_end <= time.monotonic():
            return 75
        lock_path = Path(lease['drillLockPath'])
        try:
            lock_path.parent.mkdir(parents=True, exist_ok=True)
            worker_lock = lock_path.open('a')
            fcntl.flock(worker_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            print(f'train.serve-fenced run={args.run_id} designated worker lock: {error}', file=sys.stderr)
            return 75
        path = Path(str(lock_path).removesuffix('.worker.lock'))
        if active_group(path):
            return 75
        identity = {key: lease[key] for key in ('drill_run_id', 'generation', 'drillExpiresAt')}
        command = [sys.executable, str(Path(__file__).resolve()), 'assigned-child', str(path), *command]
    child = subprocess.Popen(command, start_new_session=True, env=env,
                             pass_fds=(worker_lock.fileno(),) if worker_lock else ())

    def release():
        if group_alive(child.pid):
            return False
        Path(f'{path}.worker-group').unlink(missing_ok=True)
        worker_lock.close()
        try:
            current = decision('release', str(child.pid), timeout=pulse_interval, env=env)
            if current.get('releaseReady'):
                print(f'train.dr-drill-released run={args.run_id}', file=sys.stderr)
        except (OSError, subprocess.SubprocessError, ValueError) as error:
            print(f'train.dr-drill-release-error run={args.run_id}: {error}', file=sys.stderr)
        return True

    stall_end = started + args.stall_sec
    if designated:
        while child.poll() is None:
            remaining = min(drain_end, stall_end) - time.monotonic()
            if remaining <= 0 or read_json(Path(f'{path}.stop-request')) == identity:
                break
            try:
                decision('pulse', str(child.pid), timeout=min(pulse_interval, remaining), env=env)
            except (OSError, subprocess.SubprocessError, ValueError) as error:
                print(f'train.serve-fenced run={args.run_id} heartbeat: {error}', file=sys.stderr)
                break
            remaining = min(drain_end, stall_end) - time.monotonic()
            if remaining > 0:
                try:
                    child.wait(timeout=min(pulse_interval, remaining))
                    break
                except subprocess.TimeoutExpired:
                    continue
        if child.poll() is not None:
            return child.returncode if release() else 75
        requested = read_json(Path(f'{path}.stop-request')) == identity
        if requested or drain_end <= stall_end or time.monotonic() < stall_end:
            kill_group(child.pid, signal.SIGKILL)
            child.wait()
            if not group_alive(child.pid):
                write_json(Path(f'{path}.stopped'), identity)
            print(f'train.dr-drill-drain-abort run={args.run_id}', file=sys.stderr)
            release()
            return 75
    try:
        return child.wait(timeout=max(0, stall_end - time.monotonic()))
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
            kill_group(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                kill_group(child.pid, signal.SIGKILL)
                child.wait()
            if designated:
                release()
        return 75


if __name__ == '__main__':
    if sys.argv[1:2] == ['probe-termination']:
        print(probe_termination(Path.home() / sys.argv[2], json.loads(sys.argv[3])))
    elif sys.argv[1:2] == ['check-group']:
        print('pending' if active_group(Path(sys.argv[2])) else 'dead')
    elif sys.argv[1:2] == ['assigned-child']:
        assigned_child(Path(sys.argv[2]), sys.argv[3:])
    else:
        sys.exit(main())
