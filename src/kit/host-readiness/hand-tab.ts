import { fedStatePath, readFacts, recordFact, type Fact } from '../../fed-state/ledger.js';
import { readSeatRegistry, seatRegistryPath } from '../../loops/seat-registry.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';

// Test inside the holder's bootstrap namespace. SSH from HQ would test a different login.
export function handTabGate(timeoutMs: number) {
  return `if [ "$1 \${2:-}" = "work next" ] && { [ -n "\${ELANOUS_ELS_PANE:-}" ] || [[ "$0" = */.hq-bin/* ]]; }; then
  flag="$(dirname "$0")/.unready"
  if [ -f "$flag" ] && [ "$flag" -nt "$(dirname "$0")/spawn-gate" ]; then
    echo "Hand tab quarantined. Waiting for RUN-DOCTOR." >&2
    exit 1
  fi
  why=
  user=$(id -un) && [ -n "$user" ] || why=identity
  if [ -z "$why" ]; then
    GH_PROMPT_DISABLED=1 python3 -c 'import subprocess; subprocess.run(["gh","api","--hostname","github.com","--silent","/rate_limit"], check=True, timeout=${Math.max(1, Math.ceil(timeoutMs / 1000))})'  </dev/null || why=github-tls
  fi
  if [ -n "$why" ]; then
    tmp=$(mktemp "$flag.XXXXXX") && printf '%s\\n' "$why" > "$tmp" && mv -f "$tmp" "$flag"
    echo "Hand tab unavailable: $why. Waiting for RUN-DOCTOR." >&2
    exit 1
  fi
fi`;
}

// Only the active console counts. An SSH connection made by this sweep is never a login boundary.
export const holderProbe = `python3 - <<'PY'
import datetime, glob, json, os, subprocess
def run(*cmd):
    return subprocess.check_output(cmd, env=dict(os.environ, LC_ALL="C"), stderr=subprocess.DEVNULL, text=True).strip()
system = run("uname","-s")
login = 0
try:
    if system == "Darwin":
        now = datetime.datetime.now()
        for row in run("who").splitlines():
            f = row.split()
            if len(f) >= 5 and f[1] == "console" and f[0] == run("id","-un"):
                start = datetime.datetime.strptime(" ".join(f[2:5])+" "+str(now.year), "%b %d %H:%M %Y")
                if start > now: start = start.replace(year=now.year-1)
                login = int(start.timestamp()*1000)
    else:
        session = run("loginctl","show-seat","seat0","-p","ActiveSession","--value")
        if session and run("loginctl","show-session",session,"-p","User","--value") == str(os.getuid()):
            login = int(run("date","-d",run("loginctl","show-session",session,"-p","Timestamp","--value"),"+%s"))*1000
except Exception: pass
root = os.getenv("ELANOUS_STATE_DIR") or os.getenv("ELANOUS_CONFIG_DIR") or os.path.expanduser("~/.elanous")
for path in glob.glob(os.path.join(root,"els","holders","*.json")):
    try:
        m = json.load(open(path))
        seat, pane, start = m["title"], m["paneId"], m["startedAt"]
        if not seat.startswith("HAND-") or os.path.basename(path) != pane+".json": continue
        os.kill(m["pid"],0)
        flag = os.path.expanduser("~/${DEFAULT_SEAT_STATE_SEGMENTS[0]}/seats/"+seat+"/.hq-bin/.unready")
        failure = open(flag).readline().strip() if os.path.isfile(flag) and os.stat(flag).st_mtime*1000 >= start else ""
        print("hand_tab="+json.dumps([seat,pane,start,login,failure,system,os.environ["HOME"]]))
    except Exception: continue
PY`;

export function observeTabs(host: string, stdout: string, root: string, seatRoot: string) {
  if (!stdout.includes('hand_tab=')) return;
  const registry = readSeatRegistry(seatRegistryPath(seatRoot));
  if (registry.status !== 'ready') throw Error('Hand registry unavailable');
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('hand_tab=')) continue;
    let fields;
    try { fields = JSON.parse(line.slice('hand_tab='.length)); } catch { continue; }
    if (!Array.isArray(fields)) continue;
    const [seat, pane, start, login, failure, os, home] = fields;
    const row = registry.registry.seats.find(r => r.host === host && r.address === seat);
    if (typeof home !== 'string' || !/^HAND-[A-Z0-9-]+$/.test(seat) || !row?.target?.startsWith('els:') || row.target.split('/').at(-1) !== pane ||
        !Number.isSafeInteger(start) || start <= 0 || !['Darwin','Linux'].includes(os) || !/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(home) || home.includes('..')) continue;
    const why = ['identity','github-tls'].includes(failure) ? failure : Number.isSafeInteger(login) && start < login ? 'old-login' : '';
    if (!recordFact({ type: 'hand', source: 'GUARDIAN', kind: 'hand-tab', seat, host, ref: host + ':' + row.target.slice(4),
      state: why ? 'quarantined' : 'ready', result: why, run: String(start), receipt: JSON.stringify({ os, home }) }, fedStatePath(root)))
      throw Error('Hand readiness receipt failed');
  }
}

export function tabDir(f: Fact, seats: string) {
  const { home, os } = JSON.parse(f.receipt!);
  if (!['Darwin','Linux'].includes(os) || !/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(home) || home.includes('..') || !/^HAND-[A-Z0-9-]+$/.test(f.seat!))
    throw Error('Invalid hand layout');
  return home + '/' + DEFAULT_SEAT_STATE_SEGMENTS[0] + '/' + seats + '/' + f.seat;
}

export function tabFacts(root: string, since: Date) {
  const tabs = new Map<string, Fact>();
  for (const f of readFacts({ path: fedStatePath(root), since }).facts)
    if (f.type === 'hand' && f.source === 'GUARDIAN' && f.kind === 'hand-tab' && f.seat) tabs.set(f.seat, f);
  return tabs;
}

export function recentTab(root: string, seat: string, now = Date.now()) {
  const { liveHandPoolScalePolicy } = require('../hand-pool-scale/live.js') as typeof import('../hand-pool-scale/live.js');
  return tabFacts(root, new Date(now - Math.max(1, liveHandPoolScalePolicy().quarantineH) * 3_600_000)).get(seat);
}
