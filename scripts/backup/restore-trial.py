#!/usr/bin/env python3
# HQ-RESTORE-TRIAL — once a week the newest daily survival copy is really opened: decrypted, unpacked, every database checked, every part
# the backup names looked for. A backup nobody has opened is a guess (12-31: first real trial of a daily copy, 13 of 13 databases).
#   restore-trial.py --state-dir <state> --stage <stage> --policy <hq-survival-backup.yaml> [--weekly | --now]
# --weekly runs every day: on Sunday it tries the copy, on the other days it asks whether last Sunday's trial took place.
# Seen: one row per run in {state}/loops/hq-restore-trial/trials.jsonl. Judged: `bad`, empty = ok. Handed over: a red and a missing trial
# go to OP's seat mail, and the run fails, so the trigger's owner hears it too.
# The key goes from the store in memory into age's standard input. It is never written, passed as an argument or printed.
import argparse, datetime as dt, json, os, re, shutil, signal, sqlite3, subprocess as sp, sys, tempfile, time

A = argparse.ArgumentParser()
for name in ('--state-dir', '--stage', '--policy'): A.add_argument(name, required=True)
A.add_argument('--weekly', action='store_true'); A.add_argument('--now', action='store_true')
A.add_argument('--load', type=float, default=60); A.add_argument('--wait-min', type=float, default=20)
O = A.parse_args(); SRC = os.path.realpath(O.state_dir)
LEDGER = f'{SRC}/loops/hq-restore-trial/trials.jsonl'
KEY_NAMES = ('hq.backup.key', 'HQ_BACKUP_AGE_KEY')  # hq-backup-chain.yaml identity_vault_ids
MAX_AGE_H = 30                                      # the daily copy is made every 24 h
os.umask(0o077)
os.environ['PATH'] = os.pathsep.join([os.environ.get('PATH', '/usr/bin:/bin'), '/opt/homebrew/bin', '/usr/local/bin'])  # the clock's own PATH is short
clock = os.environ.get('RESTORE_TRIAL_NOW')         # tests only
now = dt.datetime.fromisoformat(clock) if clock else dt.datetime.now().astimezone()

def rows():
    try: return [json.loads(l) for l in open(LEDGER, encoding='utf-8') if l.strip()]
    except FileNotFoundError: return []
def keep(row):
    os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
    with open(LEDGER, 'a', encoding='utf-8') as f: f.write(json.dumps({'at': now.isoformat(timespec='seconds'), **row}, ensure_ascii=False) + '\n')
def tell(text):
    eln = shutil.which('eln') or os.path.expanduser('~/.local/share/elanous/bin/eln')
    try: ok = sp.run([eln, 'msg', 'post', '--from', 'GUARDIAN', '--to', 'OP', '--kind', 'coord', '--no-needs-reply', '--body', text], stdout=sp.DEVNULL, timeout=60).returncode == 0
    except (OSError, sp.TimeoutExpired): ok = False
    if not ok: print('OP was not told', file=sys.stderr)
    return ok
def red_letter(row):
    return f"[restore trial ❌] the daily survival copy did not pass: {' · '.join(row['bad'][:5])} · {row.get('file', 'no copy')} · rows in {LEDGER}"

def was_there():
    """On a day without a trial: did the last Sunday have one?"""
    sunday = (now - dt.timedelta(days=(now.weekday() + 1) % 7)).replace(hour=0, minute=0, second=0, microsecond=0)
    seen = rows()
    if not seen: keep({'kind': 'first-day'}); print('no trial is due yet'); return 0
    since = [r for r in seen if dt.datetime.fromisoformat(r['at']) >= sunday]
    trials = [r for r in since if r.get('kind') == 'trial']
    if trials:
        last = trials[-1]
        if last.get('bad') and not last.get('told') and not any(r.get('kind') == 'told-late' and r.get('told') for r in since):
            keep({'kind': 'told-late', 'told': tell(red_letter(last))})   # its own letter did not go out
        print('the last trial took place'); return 0
    if dt.datetime.fromisoformat(seen[0]['at']) > sunday + dt.timedelta(hours=7): print('no trial was due yet'); return 0
    if not any(r.get('kind') == 'missing' and r.get('sunday') == str(sunday.date()) and r.get('told') for r in seen):
        keep({'kind': 'missing', 'sunday': str(sunday.date()), 'told': tell(f'[restore trial ❌] no trial of the daily survival copy on Sunday {sunday.date()}. Run it by hand: scripts/backup/restore-trial.py --now · rows in {LEDGER}')})
    print(f'no trial on {sunday.date()}'); return 1

def key():
    try: held = json.load(open(f'{SRC}/secrets.json')).get('secrets') or {}
    except (OSError, ValueError): held = {}
    for name in KEY_NAMES:
        if isinstance(held.get(name), str) and 'AGE-SECRET-KEY-' in held[name]: return held[name].encode()
    raise RuntimeError('the store holds no backup key')

def trial():
    daily = f'{O.stage}/daily'
    copies = sorted(f for f in (os.listdir(daily) if os.path.isdir(daily) else []) if re.fullmatch(r'hq-daily-\d{8}-\d{6}\.tar\.zst\.age', f))
    if not copies: return {'bad': ['there is no daily copy']}
    path, born = f'{daily}/{copies[-1]}', os.path.getmtime(f'{daily}/{copies[-1]}')
    r, bad, procs, box = {'file': copies[-1], 'bytes': os.path.getsize(path), 'load': round(os.getloadavg()[0])}, [], [], None
    if now.timestamp() - born > MAX_AGE_H * 3600: bad.append(f'the newest copy is {round((now.timestamp() - born) / 3600)} hours old')
    try:
        free = shutil.disk_usage(O.stage).free
        if free < r['bytes'] * 8: raise RuntimeError('not enough free disk to unpack the copy')  # 12-31: 2.6 GB became 11.3 GB
        box = tempfile.mkdtemp(prefix='restore-trial-', dir=O.stage); t = time.time()
        a = sp.Popen(['age', '-d', '-i', '-', path], stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.DEVNULL); procs.append(a)
        z = sp.Popen(['zstd', '-d', '-q'], stdin=a.stdout, stdout=sp.PIPE); procs.append(z); a.stdout.close()
        x = sp.Popen(['tar', '-x', '-f', '-', '-C', box], stdin=z.stdout); procs.append(x); z.stdout.close()
        try: a.stdin.write(key()); a.stdin.close()
        except BrokenPipeError: pass
        ends = [x.wait(), z.wait(), a.wait()]; r['unpack_sec'] = round(time.time() - t)
        if any(ends): raise RuntimeError(f'decrypting or unpacking failed (tar, zstd, age: {ends})')
        r['files'] = sum(len(f) for _, _, f in os.walk(box)); dbs = {}
        for root, _, files in os.walk(f'{box}/elanous'):
            for n in files:
                if not n.endswith(('.db', '.sqlite')): continue
                p = os.path.join(root, n)
                try: c = sqlite3.connect(f'file:{p}?mode=ro', uri=True); dbs[os.path.relpath(p, f'{box}/elanous')] = c.execute('pragma integrity_check').fetchone()[0]; c.close()
                except sqlite3.Error as e: dbs[os.path.relpath(p, f'{box}/elanous')] = str(e)
        r['dbs'] = f"{sum(v == 'ok' for v in dbs.values())}/{len(dbs)}"
        if not dbs: bad.append('no database in the copy')
        bad += [f'database {p}: {v[:80]}' for p, v in dbs.items() if v != 'ok']
        named = re.findall(r'path: ([^,\s]+), tags: \[backup, t[12]', open(O.policy, encoding='utf-8').read())
        if not named: raise RuntimeError('the backup policy names no part')
        # A part that HQ got after the copy was made is no gap.
        def birth(p): s = os.stat(p); return getattr(s, 'st_birthtime', s.st_mtime)
        gone = [p for p in named if os.path.exists(f'{SRC}/{p}') and birth(f'{SRC}/{p}') < born and not os.path.lexists(f'{box}/elanous/{p}')]
        r['parts'] = f'{len(named) - len(gone)}/{len(named)}'; bad += [f'part missing: {p}' for p in gone]
    except (RuntimeError, OSError) as e: bad.append(str(e)[:200])
    finally:
        for p in procs:
            if p.poll() is None: p.kill()
        if box: shutil.rmtree(box, ignore_errors=True); r['removed'] = not os.path.exists(box)
    if box and not r['removed']: bad.append(f'the unpacked copy could not be removed: {box}')
    return {**r, 'bad': bad}

def stopped(*_): raise SystemExit('stopped from outside')
signal.signal(signal.SIGTERM, stopped); signal.signal(signal.SIGHUP, stopped)
if O.weekly and now.weekday() != 6: sys.exit(was_there())
if not (O.weekly or O.now): A.error('say --weekly or --now')
os.nice(19)
until = time.time() + O.wait_min * 60
while max(os.getloadavg()[:2]) >= O.load and time.time() < until: time.sleep(60)
try: row = trial()
except SystemExit as e: row = {'bad': [str(e)]}
if row['bad']: row['told'] = tell(red_letter(row))
keep({'kind': 'trial', **row}); print(json.dumps(row, ensure_ascii=False))
sys.exit(1 if row['bad'] else 0)
