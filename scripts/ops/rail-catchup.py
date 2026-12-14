#!/usr/bin/env python3
"""ISOLATED COPY (OP #271128 · RAIL-PIN-DESIRED-SHA): hardened successor candidate for seat-state/RES/tools/rail-catchup.py.

Resolves DESIRED.json (or host-scoped rail-desired.py override), validates 40-hex SHA, executes rail-now through
`eln rail run --use-desired --expected-sha <sha>` (holding .rail-now.lock), and verifies installed SHA == expected.
Does NOT overwrite live RES/tools/rail-catchup.py without explicit OP/RES/JUD cutover approval.
"""
import argparse
import datetime
import fcntl
import json
import os
import pathlib
import re
import subprocess
import sys
import time

home = pathlib.Path.home()
root = pathlib.Path(os.environ.get('ELANOUS_SEAT_STATE', str(home / 'elanous-hq/seat-state')))
own = root / 'RES-INFRA'
op_rail_dir = pathlib.Path(os.environ.get('RAIL_DIR', str(root / 'OP/rail')))
rail = pathlib.Path(os.environ.get('RAIL_NOW_SCRIPT', str(root / 'OP/tools/rail-now.sh')))
phase = pathlib.Path(os.environ.get('RAIL_PHASE_PY', str(root / 'RES/tools/phase.py')))
desired_py = pathlib.Path(os.environ.get('RAIL_DESIRED_PY', str(own / 'tools/rail-desired.py')))
eln_bin = os.environ.get('ELANOUS_BIN', str(home / '.local/share/elanous/bin/eln'))
ssh_bin = os.environ.get('RAIL_SSH_BIN', 'ssh')
adm = own / 'rail-admission'
adm.mkdir(parents=True, exist_ok=True)
facts_cli = os.environ.get('RAIL_FACTS_CLI', eln_bin)


def worker_hosts():
    """GUARDIAN-SPOT-WORKERS (CEO 12-04): the hosts a catch-up may target = the world registry's worker hosts
    (`eln world facts get workers --json` · kit/resource-facts workerHosts) — a guardian spot host is admitted like a
    permanent one, no host list here. An installed eln without the `workers` key answers through the routing keys
    (pregate · test-run · hand-placement · review) it already knows. Empty when the registry cannot be read."""
    def get(key):
        try:
            r = subprocess.run([facts_cli, 'world', 'facts', 'get', key, '--json'], capture_output=True, text=True, timeout=20)
            if r.returncode != 0 or not r.stdout.strip():
                return None
            v = json.loads(r.stdout.strip().splitlines()[-1])
            return [h for h in v if isinstance(h, str) and h] if isinstance(v, list) else None
        except Exception:
            return None
    hosts = get('workers')
    if hosts is None:
        hosts = []
        for key in ('hosts.pregate', 'hosts.test-run', 'hosts.hand-placement', 'hosts.review'):
            hosts += [h for h in (get(key) or []) if h not in hosts]
    return tuple(hosts)


p = argparse.ArgumentParser()
p.add_argument('--host', required=True, help='a worker host the world registry knows (eln world facts get workers)')
p.add_argument('--ssh-wait', type=int, default=300)
a = p.parse_args()
host = a.host
if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', host):
    p.error(f'unsafe hostname: {host!r}')
choices = worker_hosts()
if host not in choices:
    p.error(f'--host {host!r} is not a worker host in the world registry (known: {" ".join(choices) or "none — registry unreadable"})')

log = own / 'evidence' / f'catchup-{host}.log'
log.parent.mkdir(parents=True, exist_ok=True)


def event(status, reason, sha=None, installed=None):
    row = {
        'time': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'host': host,
        'status': status,
        'reason': reason,
        'desiredSha': sha,
        'installedSha': installed,
    }
    tmp = adm / f'{host}.{os.getpid()}.tmp'
    tmp.write_text(json.dumps(row) + '\n')
    os.chmod(tmp, 0o600)
    os.replace(tmp, adm / f'{host}.json')
    with log.open('a') as f:
        f.write(json.dumps(row) + '\n')
    print(json.dumps(row), flush=True)


def notify(reason):
    if os.environ.get('RAIL_CATCHUP_NO_NOTIFY') == '1':
        return
    deadline = '21:00 KST' if host == 'aws1' else '21:30 KST' if host in ('gcp2', 'elanainuc-wsl', 'elangram-wsl') else '2시간 이내'
    body = (
        f'레일 catch-up {host} 실패/보류: {reason}; 임시 격리 · 수리 담당 RES-INFRA · '
        f'시한 {deadline} · TB rail-ssh-unreachable · 상세 seat-state/RES-INFRA/evidence/catchup-{host}.log'
    )
    subprocess.run(
        [eln_bin, 'msg', 'post', '--from', 'RES-INFRA', '--to', 'OP', '--kind', 'report', body],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=30,
    )


def run(cmd, timeout, env=None):
    return subprocess.run(cmd, text=True, capture_output=True, timeout=timeout, env=env)


def version():
    r = run([ssh_bin, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'eln --version'], 15)
    if r.returncode:
        return None
    m = re.search(r'\b[0-9a-f]{40}\b', r.stdout)
    return m.group(0) if m else None


def host_result(stdout):
    for line in reversed(stdout.splitlines()):
        if not line.startswith('rail-result '):
            continue
        try:
            row = json.loads(line.removeprefix('rail-result '))
        except ValueError:
            continue
        if isinstance(row, dict) and row.get('host') == host and type(row.get('rc')) is int:
            return row
    return None


def wanted():
    if desired_py.is_file():
        r = run([sys.executable, str(desired_py), 'get', host], 15)
        if r.returncode == 0 and re.fullmatch(r'[0-9a-f]{40}', r.stdout.strip()):
            return r.stdout.strip()
    r = run([eln_bin, 'rail', 'desired', '--dir', str(op_rail_dir), '--json'], 15)
    if r.returncode:
        raise RuntimeError('host desired unavailable')
    payload = json.loads(r.stdout)
    desired = payload.get('desired') or {}
    sha_val = desired.get('sha')
    if not sha_val:
        raise RuntimeError('host desired unavailable')
    return sha_val


sha = None
try:
    sha = wanted()
    assert re.fullmatch(r'[0-9a-f]{40}', sha)
    event('BLOCKED', 'catchup pending', sha)
    end = time.monotonic() + max(0, a.ssh_wait)
    installed = None
    while True:
        installed = version()
        if installed or time.monotonic() >= end:
            break
        time.sleep(min(10, max(0.05, end - time.monotonic())))
    if not installed:
        raise RuntimeError('ssh or installed version unavailable')
    if installed == sha:
        event('READY', 'already current', sha, installed)
        sys.exit(0)
    q = run([sys.executable, str(phase), '--json'], 15)
    if q.returncode:
        raise RuntimeError('phase unavailable')
    ph = json.loads(q.stdout)
    if not ph.get('rules', {}).get('rail', False):
        raise RuntimeError('phase ' + str(ph.get('phase')) + ' forbids rail')

    now = datetime.datetime.now(datetime.timezone.utc)
    parse = lambda v: datetime.datetime.fromisoformat(v.replace('Z', '+00:00'))
    gs = root / 'RES/graph-state'
    gp = gs / 'rail-permits' / f'{host}.json'
    graph_ok = False
    if gp.is_file():
        w = json.loads(gp.read_text())
        try:
            leases = json.loads((gs / 'leases.json').read_text())
        except Exception:
            leases = []
        live = any(
            l.get('id') == w.get('leaseId') and l.get('host') == host and l.get('state') in ('active', 'draining')
            for l in leases
        )
        graph_ok = (
            w.get('issuer') == 'res-graph'
            and live
            and parse(w['start']) <= now < parse(w['end']) - datetime.timedelta(minutes=25)
        )
    if host == 'aws1' and not graph_ok:
        permit = own / 'aws1-release-rail-window.json'
        if not permit.is_file():
            raise RuntimeError('aws1 release issuer permit not recorded (no graph lease permit either)')
        w = json.loads(permit.read_text())
        if w.get('issuer') != 'REL' or not (parse(w['start']) <= now < parse(w['end']) - datetime.timedelta(minutes=25)):
            raise RuntimeError('aws1 release issuer window closed or insufficient time')

    lock = (adm / 'rail-catchup.lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX)
    if wanted() != sha:
        raise RuntimeError('desired changed before rail')
    env = os.environ.copy()
    env.update(
        RAIL_HOSTS=host,
        RAIL_USE_DESIRED='1',
        RAIL_EXPECTED_SHA=sha,
        RAIL_MIGRATE='0',
        SKIP_PIN='1',
        ELANOUS_ACTOR=env.get('ELANOUS_ACTOR', 'RES-INFRA'),
        ELANOUS_WHY=env.get('ELANOUS_WHY', f'rail-catchup:{host}'),
    )
    r = run(
        [
            eln_bin,
            'rail',
            'run',
            '--rail-dir',
            str(op_rail_dir),
            '--use-desired',
            '--expected-sha',
            sha,
            '--hosts',
            host,
            '--',
            'zsh',
            str(rail),
        ],
        1500,
        env=env,
    )
    installed = version()
    if installed != sha:
        row = host_result(r.stdout)
        if row is not None:
            reason = (f"installed SHA mismatch: installedSha={row.get('installedSha') or 'unavailable'} "
                      f"rc={row['rc']} logTail={row.get('logTail', '')}")
            event('BLOCKED', reason, sha, installed)
            notify(reason)
            sys.exit(1)
        raise RuntimeError(f'installed SHA mismatch: installedSha={installed or "unavailable"} '
                           f'rail rc={r.returncode}; host result unavailable')
    if r.returncode:
        row = host_result(r.stdout)
        if row is None or row['rc'] != 0:
            raise RuntimeError(f'rail exit {r.returncode}')
    if wanted() != sha:
        raise RuntimeError('desired changed during rail')
    event('READY', 'verified', sha, installed)
except Exception as e:
    reason = str(e)[:200]
    event('BLOCKED', reason, sha)
    notify(reason)
    sys.exit(1)
