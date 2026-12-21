import { landingLog, lagMinutes } from './install-lag.js';
import { countFeatureQueue } from './feature-queue.js';
// kit/pipeline-check probes — the live readings (git · files · ssh only · no GitHub API). Every probe runs in parallel under the
// policy's probe budget; a probe that throws, times out or finds no file leaves its measures null (unknown) and names the source in
// `unreadable`. Hosts come from the guardian's resource facts (never a list here) · a host the guardian marks down is never dialled.
import { execFile } from 'node:child_process';
import { existsSync, openSync, readFileSync, readSync, closeSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { foldRefusals, type AgentHealthRow, type HostRow, type PipelineCheckPolicy, type PipelineFacts, type RefusalRow } from './index.js';

export interface ProbeRoots { readonly stateRoot: string; readonly seatState: string; readonly elanousHome: string; readonly gitDir: string; readonly home?: string }

export function expand(t: string, r: ProbeRoots): string {
  return t.replace('{stateRoot}', r.stateRoot).replace('{seatState}', r.seatState).replace('{elanousHome}', r.elanousHome).replace('{home}', r.home ?? homedir());
}

/** The host facts the probes need (a port so sims give their own). */
export interface HostFactLite { readonly host: string; readonly down: boolean; readonly loadPerCpu: number | null; readonly local: boolean }
export interface ProbePorts {
  readonly now: () => Date;
  /** eligible hosts for the purpose with the guardian's facts */
  hosts(purpose: string): HostFactLite[];
  /** run argv with a timeout → stdout (null = failed / timed out) */
  exec(argv: readonly string[], timeoutMs: number): Promise<string | null>;
  /** previous run's OP branch names (implement stage delta) */
  prevBranches(): readonly string[] | null;
}

/** Last `bytes` of a file as jsonl rows (the first partial line dropped). Throws when the file is missing. */
export function readTailRows(path: string, bytes: number): Record<string, unknown>[] {
  const size = statSync(path).size;
  const start = Math.max(0, size - bytes);
  const fd = openSync(path, 'r');
  let text: string;
  try { const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start); text = buf.toString('utf8'); } finally { closeSync(fd); }
  const lines = text.split('\n'); if (start > 0) lines.shift();
  const out: Record<string, unknown>[] = [];
  for (const l of lines) { if (!l.trim()) continue; try { const v = JSON.parse(l) as unknown; if (v && typeof v === 'object') out.push(v as Record<string, unknown>); } catch { /* a torn line */ } }
  return out;
}

const minutesAgo = (now: Date, iso: unknown): number | null => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.round((now.getTime() - t) / 60_000)) : null;
};
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]!; };

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise(res => { const t = setTimeout(() => res(fallback), ms); (t as { unref?: () => void }).unref?.(); p.then(v => { clearTimeout(t); res(v); }, () => { clearTimeout(t); res(fallback); }); });
}

/** Collect every stage's facts. Never throws. */
export async function collectFacts(p: PipelineCheckPolicy, roots: ProbeRoots, ports: ProbePorts): Promise<PipelineFacts & { branches: readonly string[] | null }> {
  const now = ports.now(); const nowMs = now.getTime();
  const m: Record<string, number | null> = {};
  const unreadable: Record<string, string> = {};
  const src = (k: string): string => expand(p.sources.paths[k] ?? '', roots);
  const guard = <T>(name: string, fn: () => T, fb: T): T => { try { return fn(); } catch (e) { unreadable[name] = (e instanceof Error ? e.message : String(e)).slice(0, 160); return fb; } };
  m.idle_hands = guard('idle_hands', () => {
    const row = JSON.parse(readFileSync(join(roots.stateRoot, 'loop-agents', 'dsp', 'idle-hands.json'), 'utf8'));
    const age = nowMs - Date.parse(row.at);
    if (!(age >= 0 && age <= p.kpiLine.staleMin * 60_000 && Number.isSafeInteger(row.idle_hands) && row.idle_hands >= 0))
      throw new Error('Stale or invalid hand-pool reading');
    return row.idle_hands as number;
  }, null);
  const gitMs = p.sources.gitTimeoutSec * 1000;
  const git = (args: string[]) => ports.exec(['git', '--git-dir', roots.gitDir, ...args], gitMs);

  // ── supply: the conductor queue ⊕ placed batches ⊕ host holds ⊕ the goal-file reserve ──
  type Ledger = { goals?: Record<string, { status?: string; kind?: string }>; batches: Record<string, { state: string; host?: string; executionPath?: string; missionId?: string; at?: string }>; pregates?: Record<string, { state?: string; at?: string; startedAt?: string }>; hostHolds?: Record<string, { until?: string }> };
  const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const ledger = guard('conductor', () => {
    const raw = JSON.parse(readFileSync(join(src('conductor_dir'), 'ledger.json'), 'utf8')) as unknown;
    if (!isRecord(raw) || !isRecord(raw.batches)) throw new Error('conductor ledger missing batches');
    const nonempty = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
    for (const batch of Object.values(raw.batches)) {
      if (!isRecord(batch) || !nonempty(batch.state)) throw new Error('invalid conductor batch state');
      if (batch.state !== 'placed') continue;
      if (!nonempty(batch.host) || (batch.executionPath === 'mission' && !nonempty(batch.missionId))) {
        throw new Error('incomplete conductor placement');
      }
    }
    return raw as Ledger;
  }, null);
  const placedHosts = new Set<string>(); const heldHosts = new Set<string>();
  if (ledger) {
    const goals = Object.values(ledger.goals ?? {});
    m.conductor_queue = goals.filter(g => g.status === 'routed' || g.status === 'written' || g.status === 'verified').length;
    m.conductor_feature_queue = countFeatureQueue(ledger.goals ?? {}, ['routed', 'written', 'verified']);
    for (const b of Object.values(ledger.batches)) if (b.state === 'placed' && b.host) placedHosts.add(b.host);
    for (const [h, x] of Object.entries(ledger.hostHolds ?? {})) if (typeof x.until === 'string' && Date.parse(x.until) > nowMs) heldHosts.add(h);
    m.placed_batches = placedHosts.size;
    // gate: the conductor's own pregate queue (queued / running) — its wait p50
    const waiting = Object.values(ledger.pregates ?? {}).filter(x => x.state === 'queued' || x.state === 'running').map(x => minutesAgo(now, x.startedAt ?? x.at)).filter((x): x is number => x !== null);
    m.pregate_waiting = waiting.length;
    m.pregate_wait_p50_min = waiting.length ? median(waiting) : 0;
  } else { m.conductor_queue = null; m.conductor_feature_queue = null; m.pregate_wait_p50_min = null; }
  const known = new Set(Object.keys(ledger?.goals ?? {}));
  const goalFileNext = guard('goal_files', () => {
    const dir = src('goal_files_dir');
    if (!existsSync(dir)) return null;   // the board's reserve not authored yet (a fresh board after a flip) = empty, not unreadable
    for (const f of readdirSync(dir).filter(x => x.endsWith('.json')).sort()) {
      let rows: unknown;
      try { rows = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
      if (!Array.isArray(rows)) continue;
      const left = rows.filter(r => r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' && !known.has((r as { id: string }).id)).length;
      if (left > 0) return { file: f, goals: left };
    }
    return null;
  }, null);
  m.goal_files_left = guard('goal_files', () => {
    const dir = src('goal_files_dir'); let n = 0;
    if (!existsSync(dir)) return 0;
    for (const f of readdirSync(dir).filter(x => x.endsWith('.json'))) {
      try { const rows = JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown; if (Array.isArray(rows)) n += rows.filter(r => r && typeof r === 'object' && !known.has(String((r as { id?: unknown }).id))).length; } catch { /* one bad file */ }
    }
    return n;
  }, null);

  // ── hosts (ssh in parallel · dead hosts skipped) ──
  const facts = guard('hosts', () => ports.hosts(p.hosts.purpose), [] as HostFactLite[]);
  const hostProbe = async (h: HostFactLite): Promise<HostRow> => {
    const base = { host: h.host, loadPerCpu: h.loadPerCpu, placed: placedHosts.has(h.host), held: heldHosts.has(h.host) };
    if (h.down) return { ...base, reachable: false, why: 'guardian: down', batches: null, capsules: null };
    const script = `pgrep -f '${p.hosts.batchPattern}' | wc -l; pgrep -f '${p.hosts.capsulePattern}' | wc -l`;
    const argv = h.local ? ['sh', '-c', script] : [...p.hosts.sshArgv, h.host, script];
    const out = await ports.exec(argv, p.hosts.sshTimeoutSec * 1000);
    const nums = (out ?? '').trim().split(/\s+/).map(Number);
    if (out === null || nums.length < 2 || nums.some(n => !Number.isFinite(n))) return { ...base, reachable: false, why: 'probe failed or timed out', batches: null, capsules: null };
    return { ...base, reachable: true, batches: nums[0]!, capsules: nums[1]! };
  };
  const hostRowsP = Promise.all(facts.map(hostProbe));

  // ── implement: OP branches on origin (git ls-remote) ──
  const branchesP = git(['ls-remote', '--heads', 'origin', p.sources.paths.op_branch_glob ?? 'refs/heads/OP/*']).then(out => out === null ? null
    : out.split('\n').map(l => l.split('\t')[1]?.trim()).filter((x): x is string => !!x));

  // ── land: main first-parent «(#N)» commits (30 / 60 min) ⊕ landed since install ──
  const landsOf = (min: number) => git(['log', 'origin/main', '--first-parent', `--since=${new Date(nowMs - min * 60_000).toISOString()}`, '--format=%s'])
    .then(out => out === null ? null : new Set(out.split('\n').map(s => /\(#(\d+)\)\s*$/.exec(s)?.[1]).filter(Boolean)).size);
  const installed = guard('install_record', () => { const c = (JSON.parse(readFileSync(src('install_record'), 'utf8')) as { commit?: unknown }).commit; return typeof c === 'string' && /^[0-9a-f]{7,40}$/.test(c) ? c : null; }, null);
  const lagLog = installed ? git(landingLog(installed)) : Promise.resolve(null);
  const sinceInstallP = installed ? git(['rev-list', '--count', '--first-parent', `${installed}..origin/main`]).then(o => (o === null ? null : Number(o.trim()))) : Promise.resolve(null);

  const budget = p.run.probeBudgetSec * 1000;
  const [probedHostRows, branches, l30, l60, sinceInstall, pending] = await Promise.all([
    withTimeout(hostRowsP, budget, facts.map(h => ({ host: h.host, reachable: false, why: 'probe budget', loadPerCpu: h.loadPerCpu, batches: null, capsules: null, placed: placedHosts.has(h.host), held: heldHosts.has(h.host) }))),
    withTimeout(branchesP, budget, null), withTimeout(landsOf(30), budget, null), withTimeout(landsOf(60), budget, null), withTimeout(sinceInstallP, budget, null), withTimeout(lagLog, budget, null),
  ]);
  const reachableHosts = new Set(probedHostRows.filter(h => h.reachable).map(h => h.host));
  const placementByMission = new Map<string, { host: string; at: string }>();
  for (const batch of Object.values(ledger?.batches ?? {})) {
    if (batch.state !== 'placed' || batch.executionPath !== 'mission' || !batch.host || !reachableHosts.has(batch.host) || !batch.missionId) continue;
    const previous = placementByMission.get(batch.missionId);
    // Conductor writes UTC ISO timestamps. Legacy rows without one sort before dated placements.
    const at = batch.at ?? '';
    if (!previous || at > previous.at || (at === previous.at && batch.host < previous.host)) {
      placementByMission.set(batch.missionId, { host: batch.host, at });
    }
  }
  const missionsByHost = new Map<string, number>();
  for (const { host } of placementByMission.values()) {
    missionsByHost.set(host, (missionsByHost.get(host) ?? 0) + 1);
  }
  const hostRows = probedHostRows.map(host => {
    if (!ledger) return { ...host, capsules: null };
    const count = missionsByHost.get(host.host);
    return count ? { ...host, capsules: (host.capsules ?? 0) + count } : host;
  });
  m.ops_install_lag_min = lagMinutes(pending, nowMs);
  if (m.ops_install_lag_min === null) unreadable.ops_install_lag_min = 'Missing install or unreadable main history';
  const reachable = hostRows.filter(h => h.reachable);
  m.capsules = ledger && reachable.length ? reachable.reduce((n, h) => n + (h.capsules ?? 0), 0) : null;
  const idleHosts = reachable.filter(h => h.batches === 0 && !h.placed && !h.held && (h.loadPerCpu === null || h.loadPerCpu < p.hosts.loadPerCpuMax)).map(h => h.host);
  m.idle_hosts = facts.length && !reachable.length ? null : idleHosts.length;
  if (branches === null) unreadable.op_branches = 'git ls-remote failed or timed out';
  const prev = ports.prevBranches();
  m.op_branches = branches === null ? null : branches.length;
  m.op_branches_new = branches === null || prev === null ? null : branches.filter(b => !prev.includes(b)).length;
  if (l60 === null) unreadable.git_main = 'git log origin/main failed or timed out';
  m.lands_30m = l30; m.lands_60m = l60;
  m.landed_since_install = Number.isFinite(sinceInstall as number) ? sinceInstall : null;

  // ── gate: PREGATE-GREEN receipts in the last 30 min ──
  m.pregate_greens_30m = guard('pregate_green', () => {
    const dir = src('pregate_green_dir'); const since = nowMs - 30 * 60_000; let n = 0;
    for (const e of readdirSync(dir)) { try { if (statSync(join(dir, e)).mtimeMs >= since) n += 1; } catch { /* raced */ } }
    return n;
  }, null);

  // ── review: results in the last 30 min (verdict-less = no verdict) ⊕ the waiver decision age ──
  guard('review_results', () => {
    const dir = src('review_results_dir'); const since = nowMs - 30 * 60_000; let n = 0; let none = 0;
    for (const e of readdirSync(dir)) {
      if (!e.startsWith('pr-') || !e.endsWith('.json')) continue;
      const path = join(dir, e);
      try {
        if (statSync(path).mtimeMs < since) continue;
        n += 1;
        const v = (JSON.parse(readFileSync(path, 'utf8')) as { verdict?: unknown; invalid?: unknown });
        if (!['pass', 'warn', 'fail'].includes(String(v.verdict)) || v.invalid === true) none += 1;
      } catch { none += 1; }
    }
    m.review_results_30m = n; m.review_no_verdict_results_30m = none;
  }, undefined);
  m.review_waiver_age_min = guard('review_waiver', () => { const t = JSON.parse(readFileSync(src('review_waiver_tick'), 'utf8')) as { completedAt?: string; at?: string }; return minutesAgo(now, t.completedAt ?? t.at); }, null);

  // ── land: queue · train cars · refusals ──
  m.land_queue = guard('land_queue', () => readFileSync(src('land_queue'), 'utf8').split('\n').filter(l => l.trim()).length, null);
  let refusalsTop: RefusalRow[] = [];
  const train = guard('train_ledger', () => readTailRows(src('train_ledger'), p.run.readTailBytes), null);
  const landLedger = guard('land_ledger', () => readTailRows(src('land_ledger'), p.run.readTailBytes), null);
  if (train) {
    const composes = train.filter(r => r.event === 'train.compose' && Array.isArray(r.cars) && (Date.parse(String(r.at)) >= nowMs - 60 * 60_000));
    m.train_composes_60m = composes.length;
    m.train_cars_avg = composes.length ? Math.round((composes.reduce((n, r) => n + (r.cars as unknown[]).length, 0) / composes.length) * 100) / 100 : null;
  } else { m.train_cars_avg = null; }
  if (train && landLedger) {
    const fold = foldRefusals([...(train ?? []), ...(landLedger ?? [])], nowMs - p.refusals.windowMin * 60_000, p.refusals);
    refusalsTop = fold.top;
    const recent = foldRefusals([...(train ?? []), ...(landLedger ?? [])], nowMs - 30 * 60_000, p.refusals);
    m.refusals_60m = fold.top.reduce((n, r) => n + r.n, 0);
    m.review_no_verdict_30m = (m.review_no_verdict_results_30m ?? 0) + recent.noVerdict;
  } else { m.refusals_60m = null; m.review_no_verdict_30m = null; }   // one ledger unread → the sums are unknown, never partial
  if (m.review_results_30m === undefined) m.review_no_verdict_30m = null;   // review results unreadable → the review stage is unknown

  // ── health: agent graph runs in the window ──
  const agents: AgentHealthRow[] = [];
  const runsDir = src('graph_runs_dir'); const hSince = nowMs - p.health.windowMin * 60_000;
  let timeouts: number | null = null;
  for (const a of p.health.agents) {
    guard(`graph_runs:${a}`, () => {
      const dir = join(runsDir, a); let runs = 0; let failed = 0; let to = 0;
      for (const e of readdirSync(dir)) {
        if (!e.endsWith('.json')) continue;
        const path = join(dir, e);
        if (statSync(path).mtimeMs < hSince) continue;
        try {
          const r = JSON.parse(readFileSync(path, 'utf8')) as { startedAt?: string; status?: string; nodes?: Array<{ error?: string; reason?: string }> };
          if (!r.startedAt || Date.parse(r.startedAt) < hSince) continue;
          runs += 1; if (r.status === 'failed') failed += 1;
          if ((r.nodes ?? []).some(n => `${n.error ?? ''} ${n.reason ?? ''}`.includes(p.health.timeoutMarker))) to += 1;
        } catch { /* a run being written */ }
      }
      agents.push({ agent: a, runs, failed, timeouts: to }); timeouts = (timeouts ?? 0) + to;
    }, undefined);
  }
  // one agent's runs unread → the sum is unknown (never a partial total)
  m.agent_timeouts_60m = agents.length === p.health.agents.length ? timeouts : null;

  // ── rail: the last rail line ⊕ landed since install ──
  const rail = guard('rail_log', () => {
    const lines = readFileSync(src('rail_log'), 'utf8').split('\n').filter(l => l.trim());
    const last = [...lines].reverse().find(l => l.includes(p.rail.okMarker) || l.includes(p.rail.failMarker)) ?? null;
    return { lastLine: last, lastOk: last === null ? null : last.includes(p.rail.okMarker) };
  }, { lastLine: null, lastOk: null as boolean | null });
  m.rail_stale = m.landed_since_install === null || rail.lastOk === null ? null
    : (m.landed_since_install >= p.rail.landedSinceInstallMin && rail.lastOk === false ? 1 : 0);

  return { at: now.toISOString(), measures: m, hosts: hostRows, idleHosts, refusalsTop, agents, goalFileNext, rail: { installed, ...rail }, unreadable, branches };
}

/** Live ports: the guardian's resource facts · child_process execFile with a timeout · the previous branch list from state.json. */
export function liveProbePorts(stateFile: string, localHost: string | null): ProbePorts {
  return {
    now: () => new Date(),
    hosts: (purpose) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const facts = rf.resourceFacts();
      const names = rf.isRoutePurpose(purpose) ? rf.hostsFor(purpose, { facts }) : [];
      return names.map(host => {
        const f = facts.hosts.find(x => x.host === host);
        return { host, down: f?.health === 'unhealthy' || f?.registryHealth === 'down', loadPerCpu: f && typeof f.load1 === 'number' && f.ncpu ? Math.round((f.load1 / f.ncpu) * 100) / 100 : null,
          local: !!f?.hq || host === localHost };
      });
    },
    exec: (argv, timeoutMs) => new Promise(res => {
      try {
        execFile(argv[0]!, argv.slice(1), { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => res(err ? null : String(stdout)));
      } catch { res(null); }
    }),
    prevBranches: () => {
      try { const s = JSON.parse(readFileSync(stateFile, 'utf8')) as { branches?: unknown }; return Array.isArray(s.branches) ? s.branches.filter((x): x is string => typeof x === 'string') : null; } catch { return null; }
    },
  };
}
