// HOST-CAPACITY-ORDER (대표 12-04 07:13 «pregate/preflight host = current load, not list position») — the one capacity ranking.
//
// S: hosts.pregate came out in ledger priority order and the ratchet/tsc preflight took the first host — mbp (load spikes to
//    40–55 → 5 s timeouts) produced false culprits on 12-04. The land lane already ranked its tsc hosts by room
//    (land-graph/land-check-hosts) but every other heavy caller read the list in priority order.
// C: the guardian pulse writes each host's 1-min load, cores and (now) free RAM into its world row every pulse; the ranking was
//    only reachable from the land lane.
// Q: how does every heavy route (pregate · tsc · full-gate · test-run · review · burst) pick by room, from one fact set?
// A: this pure ranking, over the guardian's facts (load1/ncpu · memAvailGb · factsAt), with its numbers in the `capacity:` block of
//    graphs/policies/land-checks-remote.yaml. hostsFor(heavy purpose) returns hosts in this order — busy hosts are routed away
//    (moved last, never dropped) and unmeasured ones keep their priority order after the measured ones.
// 세 얼굴: 관측 = `eln world facts get hosts.pregate` (the order) ⊕ `LAND_CHECK_HOSTS ordered=… skipped=…` · 판단 근거 = the
//          guardian's host facts ⊕ the policy · 수복과 인계 = a stale or unmeasured fact falls back to priority order; a busy host is
//          last, never the reason a route is empty.
import { readFileSync, lstatSync, statfsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { withOpsValues } from '../ops-values/reader.js';
import { KNOB, knobOf, type KnobCarrier } from './cap-knobs.js';
import { hostCostClass } from './cost-class.js';

export interface CapacityPolicy {
  readonly minFreeCores: number; readonly maxLoadPerCpu: number; readonly maxFactAgeMin: number;
  /** free RAM (GB) below this = busy · 0 = not checked */
  readonly minMemAvailGb?: number;
  /** A load older than this is measured again before it refuses a host · 0 = never */
  readonly remeasureAfterMin?: number;
  /** BUSY-CORES-NOT-LOAD: a use reading over a shorter span than this is noise */
  readonly cpuSpanMinSec?: number;
  /** LOCAL-FIRST-PLACEMENT: free cores added to a local (not paid) host's rank · 0 = no bonus */
  readonly localBonusCores?: number;
}
export const capacityPolicyPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'land-checks-remote.yaml');

/** Strict: the `capacity:` block (throws naming the bad key). `min_mem_avail_gb` is optional (0 = not checked). */
export function parseCapacityPolicy(text: string): CapacityPolicy {
  const doc = parseYaml(text) as { capacity?: Record<string, unknown> } | null;
  const c = doc?.capacity;
  if (!c || typeof c !== 'object') throw new Error('land-checks-remote policy: capacity must be a mapping');
  const n = (k: string, optional = false): number => {
    const v = c[k];
    if (optional && v === undefined) return 0;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`land-checks-remote policy: capacity.${k} must be a non-negative number`);
    return v;
  };
  return { minFreeCores: n('min_free_cores'), maxLoadPerCpu: n('max_load_per_cpu'), maxFactAgeMin: n('max_fact_age_min'), remeasureAfterMin: n('remeasure_after_min', true), minMemAvailGb: n('min_mem_avail_gb', true), localBonusCores: n('local_bonus_cores', true), cpuSpanMinSec: n('cpu_span_min_sec', true) };
}
/** CAPACITY-OPS-VALUES: the fleet default with the ledger overlay (`eln ops-value set land-checks-remote.yaml#capacity.… `) · the
 *  per-host GUARDIAN knobs (cap-knobs.ts) still win for their host. */
export function loadCapacityPolicy(path = capacityPolicyPath(), opts: { stateRoot?: string } = {}): CapacityPolicy {
  return parseCapacityPolicy(stringifyYaml(withOpsValues('land-checks-remote.yaml', parseYaml(readFileSync(path, 'utf8')), opts)));
}

export interface CapacityFact {
  readonly host: string; readonly ncpu?: number | null; readonly load1?: number | null; readonly loadAt?: string | null;
  readonly memAvailGb?: number | null; readonly health?: string; readonly hq?: boolean;
  /** LOCAL-FIRST-PLACEMENT: a paid VM (spot or fixed) · absent = local */
  readonly paid?: boolean; readonly preemptible?: boolean;
  /** The registry row's GUARDIAN fields — its capacity knobs (load_line · min_free_cores) override this policy per host
   *  (GUARDIAN-CAPACITY-KNOBS-IN-LEDGER · cap-knobs.ts) · absent = the YAML numbers. */
  readonly guardian?: Readonly<Record<string, unknown>> | undefined;
}

/** Pure: the policy one host is judged by — GUARDIAN's ledger knobs for this host over the YAML numbers. */
export function hostCapacityPolicy(f: KnobCarrier, pol: CapacityPolicy): CapacityPolicy {
  const line = knobOf(f, KNOB.loadLine); const cores = knobOf(f, KNOB.minFreeCores);
  return line === null && cores === null ? pol : { ...pol, ...(line !== null ? { maxLoadPerCpu: line } : {}), ...(cores !== null ? { minFreeCores: cores } : {}) };
}
export interface CapacityRanking { readonly ordered: string[]; readonly skipped: { host: string; why: string }[] }

/** Pure: why a measured, fresh host is busy (null = has room). */
export function busyWhy(f: CapacityFact, policy: CapacityPolicy): string | null {
  const pol = hostCapacityPolicy(f, policy);
  const free = (f.ncpu as number) - (f.load1 as number); const lpc = (f.load1 as number) / (f.ncpu as number);
  if (free < pol.minFreeCores) return `free cores ${free.toFixed(1)} < ${pol.minFreeCores}`;
  if (lpc > pol.maxLoadPerCpu) return `load/cpu ${lpc.toFixed(2)} > ${pol.maxLoadPerCpu}`;
  if ((pol.minMemAvailGb ?? 0) > 0 && typeof f.memAvailGb === 'number' && f.memAvailGb < (pol.minMemAvailGb ?? 0)) return `free RAM ${f.memAvailGb.toFixed(0)} GB < ${pol.minMemAvailGb} GB`;
  return null;
}
const measuredFresh = (f: CapacityFact, pol: CapacityPolicy, nowMs: number): boolean => {
  const at = f.loadAt ? Date.parse(f.loadAt) : NaN;
  return typeof f.load1 === 'number' && typeof f.ncpu === 'number' && f.ncpu > 0 && Number.isFinite(at) && (nowMs - at) / 60_000 <= pol.maxFactAgeMin;
};

/**
 * Pure. `facts` = the candidate hosts in ledger order. Skip HQ · unhealthy/reserved · measured-and-busy (free cores below the line,
 * load per core above it, or free RAM below it). Measured hosts first by free cores ↓, load per core ↑, name; unmeasured / stale
 * facts after them in ledger order. Nothing left → the non-HQ candidates in ledger order (a land never stops for want of a ranking).
 */
export function rankHostsByCapacity(facts: readonly CapacityFact[], pol: CapacityPolicy, nowMs: number): CapacityRanking {
  const skipped: { host: string; why: string }[] = [];
  const measured: { host: string; free: number; lpc: number }[] = [];
  const unmeasured: string[] = [];
  const nonHq = facts.filter(f => !f.hq);
  for (const f of facts) {
    if (f.hq) { skipped.push({ host: f.host, why: 'hq' }); continue; }
    if (f.health && f.health !== 'healthy') { skipped.push({ host: f.host, why: f.health }); continue; }
    if (!measuredFresh(f, pol, nowMs)) { unmeasured.push(f.host); continue; }
    const why = busyWhy(f, pol);
    if (why) { skipped.push({ host: f.host, why }); continue; }
    measured.push({ host: f.host, free: (f.ncpu as number) - (f.load1 as number), lpc: (f.load1 as number) / (f.ncpu as number) });
  }
  measured.sort((a, b) => b.free - a.free || a.lpc - b.lpc || a.host.localeCompare(b.host));
  const ordered = [...measured.map(m => m.host), ...unmeasured];
  // LAND-REFUSAL-PATTERN (대표 12-06 09:3x «머신 원장을 보고 결정»): the never-empty fallback keeps only hosts the ledger did not rule out
  // (unhealthy · reserved stay out) — all-busy falls back to busy or unknown hosts, never to one the ledger ruled out (an unreadable
  // ledger = every default host `unknown` · those stay so a land never loses its check hosts).
  const alive = nonHq.filter(f => f.health !== 'unhealthy' && f.health !== 'reserved');
  if (ordered.length === 0 && alive.length > 0) return { ordered: alive.map(f => f.host), skipped: [...skipped, { host: '*', why: 'all-busy: ledger order' }] };
  return { ordered, skipped };
}

/** Pure: a routable list (already eligible) in capacity order — hosts with room by room, then unmeasured in the given order, then
 *  the busy ones (routed away, kept last so a route is never empty). Health/HQ are the caller's eligibility, not filtered here. */
export function capacityRouteOrder(facts: readonly CapacityFact[], pol: CapacityPolicy, nowMs: number): string[] {
  const room: { host: string; free: number; lpc: number }[] = []; const unmeasured: string[] = []; const busy: { host: string; lpc: number }[] = [];
  for (const f of facts) {
    if (!measuredFresh(f, pol, nowMs)) { unmeasured.push(f.host); continue; }
    const free = (f.ncpu as number) - (f.load1 as number); const lpc = (f.load1 as number) / (f.ncpu as number);
    // LOCAL-FIRST-PLACEMENT: a local host ranks as if it had local_bonus_cores more free (room only — busy stays busy)
    const bonus = hostCostClass(f) === 0 ? pol.localBonusCores ?? 0 : 0;
    if (busyWhy(f, pol)) busy.push({ host: f.host, lpc }); else room.push({ host: f.host, free: free + bonus, lpc });
  }
  room.sort((a, b) => b.free - a.free || a.lpc - b.lpc || a.host.localeCompare(b.host));
  busy.sort((a, b) => a.lpc - b.lpc || a.host.localeCompare(b.host));
  return [...room.map(r => r.host), ...unmeasured, ...busy.map(b => b.host)];
}

/** BUSY-CORES-NOT-LOAD: Linux's running totals since boot. A core waiting for the disk is not idle here: only the idle column is. */
export interface CpuTicks { readonly total: number; readonly idle: number; readonly at: string }
export const CPU_TICKS = `awk '/^cpu /{t=0; for(i=2;i<=9;i++) t+=$i; printf "%.0f %.0f\\n", t, $5; exit}' /proc/stat 2>/dev/null || true`;   // a Mac has no such file: the probe must still succeed
export function cpuTicks(line: string | undefined, at: string): CpuTicks | null {
  const m = /^(\d+) (\d+)$/u.exec((line ?? '').trim());
  return m && Number(m[1]) >= Number(m[2]) && Number(m[1]) > 0 ? { total: Number(m[1]), idle: Number(m[2]), at } : null;
}
/** This machine's own totals · null = none (a Mac). The same awk line as the remote probe, so both count alike. */
export function localCpuTicks(run: typeof spawnSync = spawnSync, at = new Date().toISOString()): CpuTicks | null {
  return process.platform === 'linux' ? cpuTicks(String(run('sh', ['-c', CPU_TICKS], { encoding: 'utf8', timeout: 5_000 }).stdout ?? ''), at) : null;   // not-policy: a local file read
}
export function readTicks(v: unknown): CpuTicks | null {
  const t = v as CpuTicks | null | undefined;
  return t && typeof t === 'object' && Number.isFinite(t.total) && Number.isFinite(t.idle) && typeof t.at === 'string' ? t : null;
}
/** Pure: the cores in use between two readings · null = no answer (a reboot, too short a span, or one longer than a fact may live). */
export function coresUsed(prev: CpuTicks | null, next: CpuTicks | null, ncpu: number | null, pol: CapacityPolicy): number | null {
  if (!prev || !next || !ncpu) return null;
  const total = next.total - prev.total, idle = next.idle - prev.idle, sec = (Date.parse(next.at) - Date.parse(prev.at)) / 1_000;
  if (!(sec >= (pol.cpuSpanMinSec ?? 0) && sec <= pol.maxFactAgeMin * 60) || !(total > 0) || idle < 0 || idle > total) return null;
  return Math.round((1 - idle / total) * ncpu * 100) / 100;   // not-policy: two decimals
}

/** Pure: what the host row keeps after a probe. No reading clears the old answer. Too short a span keeps the last answer and
 *  its reading, so the next probe has a full one (12-23: six pulses in one minute left almost no answer to read). */
export function cpuRow(prev: { cpuUsed?: number | null; cpuTicks?: CpuTicks | null } | null, ticks: CpuTicks | null | undefined, ncpu: number | null, pol: CapacityPolicy | null):
  { cpuUsed: number | null; cpuTicks: CpuTicks | null } | null {
  const old = prev?.cpuTicks ?? null;
  if (!ticks || !pol) return old || prev?.cpuUsed != null ? { cpuUsed: null, cpuTicks: null } : null;
  const sec = old ? (Date.parse(ticks.at) - Date.parse(old.at)) / 1_000 : Infinity;
  if (old && sec >= 0 && sec < (pol.cpuSpanMinSec ?? 0)) return { cpuUsed: prev?.cpuUsed ?? null, cpuTicks: old };
  return { cpuUsed: coresUsed(old, ticks, ncpu, pol), cpuTicks: ticks };
}

/** Parse the available 1K blocks from df into MiB; invalid measurements fail closed. */
export function parseDiskFreeKb(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const kb = Number(value.trim());
  return Number.isSafeInteger(kb) ? kb / 1024 : null;
}

export function validDiskFreeMb(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Root volume free space, kept separate from work-directory capacity. */
export function rootDiskFreeMb(free: (path: string) => number = p => { const fs = statfsSync(p); return fs.bavail * fs.bsize / 1024 ** 2; }): number | null {
  try { const n = free('/'); return validDiskFreeMb(n) ? n : null; } catch { return null; }
}
export const ROOT_DISK_FREE_KB = `df -Pk / 2>/dev/null | awk 'NR==2 {print $4}'`;
export const WORK_DIRS = ['', '/fleet-work'] as const;

/** Fleet work lives under fleet-work when present, otherwise under home. A broken link is
 * treated as present so an unreadable work disk never falls back to another disk. */
export function localDiskFreeMb(home = homedir(), free: (path: string) => number = p => { const fs = statfsSync(p); return fs.bavail * fs.bsize / 1024 ** 2; }): number | null {
  const work = home + WORK_DIRS[1];
  try { const n = free(work); return validDiskFreeMb(n) ? n : null; } catch {
    try { lstatSync(work); return null; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    try { const n = free(home); return validDiskFreeMb(n) ? n : null; } catch { return null; }
  }
}
/** Free KB on the disk containing the work directory; empty means unreadable. */
export const DISK_FREE_KB = `d="$HOME${WORK_DIRS[1]}"; if [ ! -e "$d" ] && [ ! -L "$d" ]; then d="$HOME"; fi; if out=$(df -Pk "$d" 2>/dev/null); then printf '%s\n' "$out" | awk 'NR==2 && $4 ~ /^[0-9]+$/ {print $4}'; fi`;

/** Batch folders live under fleet-work; before it exists they will be created on HOME. */
export function localWorkDiskFreeMb(home = homedir(), free: (path: string) => number = p => { const fs = statfsSync(p); return fs.bavail * fs.bsize / 1024 ** 2; }): number | null {
  const work = join(home, 'fleet-work');
  let path = work;
  try { lstatSync(work); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    path = home;
  }
  try { const value = free(path); return validDiskFreeMb(value) ? value : null; } catch { return null; }
}
/** Free KB where fleet-work resides, or HOME before the directory is created. Empty means unread. */
export const WORK_DISK_FREE_KB = DISK_FREE_KB;

/** One shell line → free RAM in KB (Linux MemAvailable · macOS (free + inactive + speculative) × page size) · empty = unread. */
export const MEM_AVAIL_KB = `awk '/^MemAvailable:/{print $2; exit}' /proc/meminfo 2>/dev/null || vm_stat 2>/dev/null | awk '/page size of/{ps=$8} /Pages free|Pages inactive|Pages speculative/{gsub(/\\./,"",$NF); n+=$NF} END{if(n) printf "%d\\n", n*ps/1024}'`;
/** This computer's own free RAM in GB, read the way every other server's is (MEM_AVAIL_KB). 12-31: HQ's row said 0 GB while about
 *  45 were free, because Node's freemem() counts only the «free» pages on a Mac and leaves out the inactive ones; work is placed by
 *  this number. A reading that fails falls back to freemem(), as before. */
export function localMemAvailGb(read: () => string | undefined = () => { const r = spawnSync('sh', ['-c', MEM_AVAIL_KB], { encoding: 'utf8', timeout: 5_000 }); return r.status === 0 ? r.stdout : undefined; }, fallbackBytes: () => number = freemem): number { // not-policy: one local command
  let line: string | undefined;
  try { line = read(); } catch { line = undefined; }
  return memGb(line?.trim().split('\n').at(-1)) ?? Math.round(fallbackBytes() / 2 ** 30);
}

/** Pure: the KB line → GB (rounded) · null = unread. */
export function memGb(line: string | undefined): number | null {
  const kb = Number((line ?? '').trim());
  return Number.isFinite(kb) && kb > 0 ? Math.round(kb / 2 ** 20) : null;
}
