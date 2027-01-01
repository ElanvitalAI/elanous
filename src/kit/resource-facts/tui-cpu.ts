import { parsePsCpuTimeSeconds } from '../tui-idle-cpu/index.js';
import { liveSeatRoles, seatRuleOf } from '../seat-area/index.js';
import type { AvailabilityPolicy } from './availability.js';

// Send no argv or environment over SSH. Old manifests have no pane column.
export const TUI_CPU_PROBE = String.raw`(
  export LC_ALL=C
  root="$ELANOUS_STATE_DIR"
  [ -n "$root" ] || root="$HOME/.elanous"
  db="$root/pty/manifest.db"
  if [ -f "$db" ]; then
    query="FROM pty_manifest WHERE kind='tui' AND alive=1 AND id='tui:'||owner_pid"
    sqlite3 -batch -init /dev/null -readonly "$db" "SELECT 'T',owner_pid,seat,turn_state,turn_at,started_at,els_pane $query" ||
      sqlite3 -batch -init /dev/null -readonly "$db" "SELECT 'T',owner_pid,seat,turn_state,turn_at,started_at,NULL $query"
  fi
  date '+D|%s'
  ps -ww -Ao pid=,pcpu=,time=,etime=,args= | awk '
    $5 ~ /(^|\/)(bun|node|bunx)$/ && $6 ~ /(^|\/)elanous\.mjs$/ || $5 ~ /(^|\/)(elanous(\.mjs)?|eln)$/ {
      print "P|" $1 "|" $2 "|" $3 "|" $4 "|" ($0 ~ / --provider[ =]/ || NF <= 5)
    }'
) 2>/dev/null || :`;

export interface TuiCpu {
  pid: number;
  cpuPercent: number;
  cpuSeconds: number;
  seat?: string;
  pane?: string;
  turn: 'idle' | 'busy' | 'unknown';
  turnAt?: number;
  hotSince?: number;
}

export function parseTuiCpu(lines: string[]): TuiCpu[] {
  const manifest = new Map<number, string[]>();
  const samples: TuiCpu[] = [];
  let now = NaN;
  for (const line of lines) {
    const [tag, id, ...fields] = line.split('|');
    const pid = Number(id);
    if (tag === 'D') now = pid;
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    if (tag === 'T' && fields.length === 5) manifest.set(pid, fields);
    if (tag !== 'P') continue;
    const [percent, time, elapsed, provider] = fields;
    const cpuSeconds = parsePsCpuTimeSeconds(time ?? '');
    const age = parsePsCpuTimeSeconds(elapsed ?? '');
    if (cpuSeconds === null || !Number.isFinite(Number(percent))) continue;
    const [seat, state, at, start, pane] = manifest.get(pid) ?? [];
    // A stale row from a recycled PID predates this process (ps and date round to seconds).
    const matched = age !== null && Number(start) >= (now - age - 1) * 1000;
    if (!matched && provider !== '1') continue;
    const sample: TuiCpu = { pid, cpuPercent: Number(percent), cpuSeconds, turn: 'unknown' };
    if (matched) {
      if (seat && /^[A-Za-z0-9_-]+$/.test(seat)) sample.seat = seat;
      if (pane && /^[A-Za-z0-9_.:-]+$/.test(pane)) sample.pane = pane;
      if ((state === 'idle' || state === 'busy') && Number(at) >= Number(start)) {
        sample.turn = state;
        sample.turnAt = Number(at);
      }
    }
    samples.push(sample);
  }
  return samples;
}

export function tuiCpuFacts(host: string, samples: TuiCpu[], meta: Record<string, unknown> | undefined,
  now: number, policy: NonNullable<AvailabilityPolicy['tuiCpu']>) {
  const previous: TuiCpu[] = Array.isArray(meta?.tuiCpu) ? meta.tuiCpu : [];
  const last = Date.parse(String(meta?.factsAt));
  const tuiCpuBreaches: { host: string; seat: string; pid: number; since: number; cpuPercent: number }[] = [];
  const tuiCpu = samples.map(sample => {
    const old = previous.find(row => row?.pid === sample.pid);
    if (!old || !Number.isFinite(old.cpuSeconds) || !(now > last) || sample.cpuSeconds < old.cpuSeconds) return sample;
    // Linux ps %CPU is a lifetime average. Measure consumption between probes instead.
    const percent = (sample.cpuSeconds - old.cpuSeconds) * 100_000 / (now - last);
    const current = { ...sample, cpuPercent: percent };
    const { seat, pid } = sample;
    if (!seat || !sample.turnAt || sample.turn !== 'idle' || old.turn !== 'idle' || old.turnAt !== sample.turnAt ||
        old.seat !== seat || percent <= policy.threshold) return current;
    const role = seatRuleOf(seat, liveSeatRoles().policy);
    if (role.key === 'default' || role.rule.kind !== 'hand') return current;
    const since = old.hotSince ?? last;
    if (now - since >= policy.windowMs) tuiCpuBreaches.push({ host, seat, pid, since, cpuPercent: percent });
    return { ...current, hotSince: since };
  }).sort((a, b) => b.cpuPercent - a.cpuPercent || a.pid - b.pid).slice(0, policy.topN);
  return { tuiCpu, tuiCpuBreaches };
}
