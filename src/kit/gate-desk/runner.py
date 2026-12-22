"""Linux desk supervisor: own a process group, adopt orphans, and wait for every child."""
import ctypes
import os
import signal
import subprocess
import sys
import time

# No payload starts unless orphan adoption is available.
if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
    raise OSError(ctypes.get_errno(), 'desk subreaper unavailable')
# Probe escalation support before starting any payload.
if not hasattr(signal, 'pidfd_send_signal'):
    raise RuntimeError('desk supervisor requires Python pidfd support')
os.close(os.pidfd_open(os.getpid()))
me = os.getpid()
stopping = False
deadline = None

def stop(signum, frame):
    global stopping, deadline
    if stopping:
        return
    stopping = True
    deadline = time.monotonic() + float(sys.argv[1])
    os.killpg(me, signal.SIGTERM)

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
env = dict(os.environ, ELANOUS_DESK_PGID=str(me))
child = subprocess.Popen(sys.argv[2:], env=env)
rc = 0
while True:
    try:
        pid, status = os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        break
    if pid:
        if pid == child.pid:
            rc = os.waitstatus_to_exitcode(status)
            stop(None, None)  # payload exit also cleans up leftover descendants
        continue
    if deadline is not None and time.monotonic() >= deadline:
        # Keep the adopting supervisor alive to reap; kill only members of its exact group.
        for entry in os.listdir('/proc'):
            if not entry.isdigit() or int(entry) == me:
                continue
            try:
                # A pidfd pins the member across exit/PID reuse between inspection and signaling.
                fd = os.pidfd_open(int(entry))
                try:
                    if os.getpgid(int(entry)) == me:
                        signal.pidfd_send_signal(fd, signal.SIGKILL)
                finally:
                    os.close(fd)
            except ProcessLookupError:
                pass
    time.sleep(0.02)
sys.exit(rc if rc >= 0 else 128 - rc)
