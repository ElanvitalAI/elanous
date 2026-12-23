// TRAIN-PRETSC-HOST-FIT (12-08 20:39 landing audit top-1) — the pre-tsc host is picked by measured fitness, a host that keeps timing
// out is benched for every car, and a car whose pre-tsc timed out on one host is re-picked onto the next host instead of being held.
//
// S: the train's freshness pre-tsc took the first host of the CPU ⊕ RAM ranking. 12-08 19:39–20:39 KST: 7 holds «pre-tsc@minih
//    rc=124» (+3 parked) — minih green p90 899 s over 12 h against a 600 s budget, while minim5 answered in 2–47 s. The only host
//    exclusion was per car (≥2 unmeasured for the SAME car), so each new car paid minih's timeout again, and the car was held a tick.
// C: train.jsonl already carries every attempt's wall time (`train.shard-attempt` · sec · timeoutSec · PRETSC-TIMEOUT-MEASURED).
// Q: how does the pick learn from that ledger, across cars, without a host list literal?
// A: pure functions here over the ledger rows ⊕ graphs/policies/land-train.yaml `freshness.pretsc_host_fit` (no numbers in code):
//    · fit   = a host's pre-tsc p90 (green ⊕ red ⊕ timed-out wall time · window_min · ≥ min_samples) ≤ timeout · fit_ratio → keeps its
//              place · unfit hosts move behind the fit ones by p90 ascending (never dropped · fewer samples = unmeasured = keeps place)
//    · bench = a host whose last bench_after pre-tsc attempts all timed out (recorded rc 124) leaves the pool for bench_min after the
//              last one · every host benched → the pool unchanged (the slot gate's wait decides, reason in the ledger)
//    · repick = a timed-out attempt (rc 124) re-runs on the pool minus that host, up to `repick` times, before the car is held.
// 세 얼굴: 관측 = train.jsonl `train.pretsc-host-fit` (benched · unfit) ⊕ `train.pretsc-repick` · 판단 근거 = the attempt rows' sec ⊕ the
//          YAML block · 수복과 인계 = next fit host in the same tick; all benched → old pool ⊕ hold (next tick re-reads the ledger).
import type { ShardResult } from './body.js';

export interface PretscHostFitPolicy {
  windowMin: number;
  minSamples: number;
  fitRatio: number;
  benchAfter: number;
  benchMin: number;
  repick: number;
  /** full type checks one host runs at a time · absent = no bound (every car picks for itself, the old behaviour) */
  perHost?: number;
  /** how often a car waiting for a free host looks again */
  waitPollSec?: number;
}

/** `rc` = the runner's exit code (rows since TRAIN-PRETSC-HOST-FIT) · absent on older rows. */
export interface PretscAttempt { at: number; host: string; verdict: string; sec: number; timeoutSec: number; rc?: number }

/** The pre-tsc attempt rows of the train ledger since `sinceMs`. A row is pre-tsc when it says so (`pretsc: true`) or — rows written
 *  before that field — when it is a tsc attempt whose bound is the pre-tsc budget (the combined check runs under check.timeout_sec). */
export function readPretscAttempts(lines: string, pretscTimeoutSec: number, checkTimeoutSec: number, sinceMs: number): PretscAttempt[] {
  const out: PretscAttempt[] = [];
  for (const line of lines.split('\n')) {
    if (!line.includes('"train.shard-attempt"')) continue;
    try {
      const r = JSON.parse(line) as { at?: string; event?: string; shard?: string; host?: string; verdict?: string; sec?: number; timeoutSec?: number; pretsc?: boolean; rc?: number };
      if (r.event !== 'train.shard-attempt' || r.shard !== 'tsc' || !r.host || typeof r.sec !== 'number' || typeof r.timeoutSec !== 'number') continue;
      const pre = r.pretsc ?? (r.timeoutSec === pretscTimeoutSec && r.timeoutSec !== checkTimeoutSec);
      if (!pre) continue;
      const at = Date.parse(r.at ?? '');
      if (!Number.isFinite(at) || at < sinceMs) continue;
      out.push({ at, host: r.host, verdict: r.verdict ?? 'unmeasured', sec: r.sec, timeoutSec: r.timeoutSec, ...(typeof r.rc === 'number' ? { rc: r.rc } : {}) });
    } catch { /* an incomplete ledger line */ }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** A timed-out attempt: the recorded rc 124 (train budget or the runner's own bound) · a row without rc (before this change) = an
 *  unmeasured attempt that ran the whole budget. */
export const timedOut = (a: PretscAttempt): boolean => a.verdict !== 'green' && a.verdict !== 'red' && (a.rc !== undefined ? a.rc === 124 : a.sec >= a.timeoutSec);

export interface PretscHostFit {
  hosts: string[];
  benched: { host: string; streak: number; untilMs: number }[];
  unfit: { host: string; p90: number; n: number }[];
  /** every pool host benched → the pool is returned unchanged and this says why */
  allBenched: boolean;
}

/** Order the pre-tsc pool by measured fitness: fit and unmeasured hosts in their capacity order, then unfit hosts by p90 ascending
 *  (the least slow first) · benched hosts left out. */
export function pretscHostFit(pool: readonly string[], attempts: readonly PretscAttempt[], policy: PretscHostFitPolicy, timeoutSec: number, nowMs: number): PretscHostFit {
  const since = nowMs - policy.windowMin * 60_000;
  const benched: PretscHostFit['benched'] = [];
  const unfit: PretscHostFit['unfit'] = [];
  for (const host of pool) {
    const mine = attempts.filter(a => a.host === host);
    // bench: the trailing run of timeouts (a green, a red or a quick unmeasured ends it), counted over the whole read
    let streak = 0;
    for (let i = mine.length - 1; i >= 0 && timedOut(mine[i]!); i--) streak++;
    const last = mine[mine.length - 1];
    if (policy.benchAfter > 0 && streak >= policy.benchAfter && last && last.at + policy.benchMin * 60_000 > nowMs) {
      benched.push({ host, streak, untilMs: last.at + policy.benchMin * 60_000 });
      continue;
    }
    // fitness: p90 of the wall time of answered (green · red) and timed-out attempts in the window
    const secs = mine.filter(a => a.at >= since && (a.verdict === 'green' || a.verdict === 'red' || timedOut(a))).map(a => a.sec).sort((x, y) => x - y);
    if (secs.length < policy.minSamples) continue;
    const p90 = secs[Math.min(secs.length - 1, Math.ceil(secs.length * 0.9) - 1)]!;
    if (p90 > timeoutSec * policy.fitRatio) unfit.push({ host, p90, n: secs.length });
  }
  const out = new Set(benched.map(b => b.host));
  const slow = new Map(unfit.map(u => [u.host, u.p90]));
  const fit = pool.filter(h => !out.has(h) && !slow.has(h));
  const behind = pool.filter(h => slow.has(h)).sort((a, b) => slow.get(a)! - slow.get(b)!);
  const hosts = [...fit, ...behind];
  if (!hosts.length) return { hosts: [...pool], benched, unfit, allBenched: pool.length > 0 };
  return { hosts, benched, unfit, allBenched: false };
}

/** The host a pre-tsc attempt ran on and its rc, read from runShard's detail («pre-tsc@<host> rc=<n> · …»). */
export function pretscAttemptOf(detail: string): { host: string; rc: number } | null {
  const m = /\bpre-tsc@(\S+) rc=(-?\d+)/.exec(detail);
  return m ? { host: m[1]!, rc: Number(m[2]) } : null;
}

/** Run the pre-tsc; an attempt that timed out (rc 124) is re-run on the pool minus the hosts already tried, up to `repick` times. */
export async function pretscWithRepick(hosts: readonly string[], prePool: readonly string[], repick: number,
  run: (hosts: string[], prePool: string[]) => Promise<ShardResult>,
  note: (row: { event: 'train.pretsc-repick'; from: string; rc: number; to: string[] }) => void,
  opts?: { signal?: AbortSignal; deadlineMs?: number; now?: () => number }): Promise<ShardResult> {
  const tried = new Set<string>();
  const budgetGone = () => opts?.signal?.aborted === true || (opts?.deadlineMs !== undefined && (opts.now?.() ?? Date.now()) >= opts.deadlineMs);
  if (budgetGone()) return { verdict: 'unmeasured', detail: 'pre-tsc@- rc=124 · wall budget exhausted', signature: 'tsc:124' };
  let r = await run([...hosts], [...prePool]);
  for (let i = 0; i < repick && r.verdict === 'unmeasured' && !budgetGone(); i++) {
    const a = pretscAttemptOf(r.detail);
    if (!a || a.rc !== 124) break;
    tried.add(a.host);
    const left = hosts.filter(h => !tried.has(h));
    if (!left.length) break;
    note({ event: 'train.pretsc-repick', from: a.host, rc: a.rc, to: left });
    r = await run(left, prePool.filter(h => !tried.has(h)));
  }
  return r;
}

// TRAIN-TSC-ONE-HEAVY-SLOT (12-22 20:24 landing audit top-1 «other:hold»). Cars run their pre-tsc side by side and each ranked the hosts
// alone, so all of them chose the same first host: 18:58 nine on aws8 (all cut at 599 s), 20:00 eight on msb1, 20:43 four on minim5 and
// three on aws8 — 20 `pretsc-timeout` and no landing in two hours, while one check alone takes 37–90 s on those hosts.
// One process shares one PretscHosts: a car takes the first host in its own order that runs fewer than perHost of our checks and holds no
// other full type check (`occupied`), waits when there is none, and spends that wait inside its own wall. The wall is not raised.
export class PretscHosts {
  private readonly mine = new Map<string, number>();
  private readonly wake = new Set<() => void>();
  /** when a look found the host occupied · every waiting car shares that answer for one poll */
  private readonly busyAt = new Map<string, number>();
  constructor(private readonly occupied: (host: string, limit: { timeoutMs: number; signal?: AbortSignal }) => Promise<boolean> = async () => false) {}

  running(host: string): number { return this.mine.get(host) ?? 0; }

  /** `freed` = one of our checks ended there, so a waiting car may go in. A look that found the host occupied freed nothing: waking the others
   *  then made each of them look and wake the rest, without a pause (12-23 10:42: 616 ssh a minute from HQ, 360 of them to one host). */
  private leave(host: string, freed: boolean): void {
    this.mine.set(host, this.running(host) - 1);
    if (freed) for (const w of [...this.wake]) w();
  }

  /** One look at a host, never past the car's wall or its abort. An unreadable host counts as free: the runner's own slot gate decides. */
  private async probe(host: string, deadlineMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false; // an abort that came first fires no event
    const timeoutMs = Math.max(1, deadlineMs - Date.now());
    let end!: () => void;
    const stopped = new Promise<boolean>(done => { end = () => done(false); });
    const timer = setTimeout(end, timeoutMs);
    signal?.addEventListener('abort', end, { once: true });
    try { return await Promise.race([this.occupied(host, { timeoutMs, ...(signal ? { signal } : {}) }).then(x => !x, () => true), stopped]); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', end); }
  }

  /** The first free host in `hosts`, already counted as ours · null = the wall or the signal ended the wait. */
  private async take(hosts: readonly string[], perHost: number, pollMs: number, deadlineMs: number, signal?: AbortSignal): Promise<string | null> {
    for (;;) {
      for (const host of hosts) {
        if (this.running(host) >= perHost || Date.now() - (this.busyAt.get(host) ?? -Infinity) < pollMs) continue;
        this.mine.set(host, this.running(host) + 1);   // counted before the probe: a second car must not pass it meanwhile
        const free = await this.probe(host, deadlineMs, signal);
        if (free && !signal?.aborted && Date.now() < deadlineMs) return host;
        const over = signal?.aborted || Date.now() >= deadlineMs;
        this.leave(host, over); // a car that gives up has learned nothing: the next one looks for itself
        if (over) return null;
        this.busyAt.set(host, Date.now());
      }
      const left = deadlineMs - Date.now();
      if (signal?.aborted || left <= 0) return null;
      // the shared answer of a host may end sooner than a whole poll: look again then, or a freed host is seen almost two polls late
      const again = hosts.map(h => (this.busyAt.get(h) ?? -Infinity) + pollMs - Date.now()).filter(ms => ms > 0);
      await new Promise<void>((done) => {
        const end = () => { clearTimeout(timer); this.wake.delete(end); signal?.removeEventListener('abort', end); done(); };
        const timer = setTimeout(end, Math.min(pollMs, left, ...again));
        this.wake.add(end);
        signal?.addEventListener('abort', end, { once: true });
      });
    }
  }

  /** Run on one free host. An answer that measured nothing for a reason of the host (not our wall: rc 124 is `pretscWithRepick`'s) moves
   *  on to the next free host while time is left. */
  async run(hosts: readonly string[], policy: PretscHostFitPolicy, opts: { signal?: AbortSignal; deadlineMs: number },
    check: (host: string) => Promise<ShardResult>, note: (row: { event: 'train.pretsc-host-wait'; waitedSec: number; host: string | null }) => void): Promise<ShardResult> {
    const tried = new Set<string>();
    let last: ShardResult | null = null;
    while (tried.size < hosts.length) {
      const from = Date.now();
      const host = await this.take(hosts.filter(h => !tried.has(h)), policy.perHost!, policy.waitPollSec! * 1000, opts.deadlineMs, opts.signal);
      const waitedSec = Math.round((Date.now() - from) / 1000);
      if (waitedSec >= policy.waitPollSec! || !host) note({ event: 'train.pretsc-host-wait', waitedSec, host });
      if (!host) return last ?? { verdict: 'unmeasured', detail: `pre-tsc@- rc=124 · no free host in ${waitedSec} s`, signature: 'tsc:124' };
      try { last = await check(host); } finally { this.leave(host, true); }
      if (last.verdict !== 'unmeasured' || pretscAttemptOf(last.detail)?.rc === 124) return last;
      tried.add(host);
    }
    return last ?? { verdict: 'unmeasured', detail: 'tsc: no eligible shard host', signature: 'tsc:no-eligible-host' };
  }
}
