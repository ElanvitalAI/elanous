"""HEAL worker probe. Only identities and counters cross the SSH boundary."""
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import time

policy = json.loads(sys.argv[1])
root = os.environ.get("ELANOUS_STATE_DIR") or os.path.expanduser("~/.elanous")
registry = os.path.join(root, "res/reaper/registry.jsonl")
try:
    with open(registry) as stream:
        owners = [json.loads(line) for line in stream if line.strip()]
except FileNotFoundError:
    # A server where nothing has registered yet, as every pull-road server (12-29): it is measured, and nothing is ended there.
    owners = None
except (OSError, ValueError, KeyError) as error:
    sys.exit("Owner registry unknown: " + str(error))

def cpu_times():
    with open("/proc/stat") as stream:
        fields = stream.readline().split()
    if fields[0] != "cpu" or len(fields) < 5:
        raise ValueError("Missing CPU counters")
    values = [int(value) for value in fields[1:9]]
    return sum(values), values[3] + (values[4] if len(values) > 4 else 0)

try:
    total1, free1 = cpu_times()
    time.sleep(0.2)
    total2, free2 = cpu_times()
    if total2 <= total1 or not 0 <= free2 - free1 <= total2 - total1:
        raise ValueError("Invalid CPU counters")
    free_cores = os.cpu_count() * (free2 - free1) / (total2 - total1)
except (OSError, ValueError, TypeError) as error:
    sys.exit("CPU usage unknown: " + str(error))
rows = subprocess.check_output(["ps", "-axww", "-o", "uid=,pid=,ppid=,pgid=,pcpu=,lstart=,command="],
                               env=dict(os.environ, LC_ALL="C"), text=True, errors="replace")
samples = []
idle = 0
for line in rows.splitlines():
    fields = line.split(None, 10)
    if len(fields) != 11 or fields[0] != str(os.getuid()):
        continue
    pid, parent, group = map(int, fields[1:4])
    cpu, cmd = float(fields[4]), fields[10]
    if pid <= 1 or group <= 1:
        continue
    if pid in policy.get("idlePids", []):
        idle += cpu
        continue
    browser = re.match(r"^(?:/[^ ]*/)?(?:chrome|chromium|chrome-headless-shell|google-chrome)(?: |$)|^/Applications/(?:Google Chrome|Chromium)\.app/.*Helper", cmd)
    runner = re.match(r"^(?:/[^ ]*/)?bun(?:-[\d.]+)? test(?: |$)", cmd)
    if not (runner or (browser and re.search(r" --(?:type=renderer|headless(?:=\S+)?)(?: |$)", cmd))):
        continue
    matches = [r for r in owners or [] if r["pid"] == pid or r["pgid"] == group]
    if parent != 1:
        continue
    if matches:
        import datetime
        now = datetime.datetime.now(datetime.timezone.utc).timestamp()
        if any(datetime.datetime.fromisoformat(r["at"].replace("Z", "+00:00")).timestamp() + r["ttlMs"]/1000 > now for r in matches):
            continue
    idle += cpu
    if cpu < policy["cpu"]:
        continue
    identity = hashlib.sha256(str(fields[5:]).encode()).hexdigest()
    key = str(pid) + "/" + identity
    sent = False
    if owners is not None and key in policy["reap"] and not matches:
        # Check again at delivery. Never escalate to a group or an unverified replacement.
        current = subprocess.check_output(["ps", "-ww", "-p", str(pid), "-o", "ppid=,lstart=,command="],
                                          env=dict(os.environ, LC_ALL="C"), text=True, errors="replace").strip().split(None, 6)
        if current != ["1"] + fields[5:]:
            continue
        os.kill(pid, signal.SIGTERM)
        sent = True
    samples.append(dict(key=key, cpu=cpu, sent=sent, owner=matches[-1]["by"] if matches else None))
print(json.dumps(dict(cores=os.cpu_count(), idle=idle, freeCores=free_cores, samples=samples)))
