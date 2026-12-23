// FED-OBSERVE — `eln fed snapshot [--json] [--anomalies]` and `eln fed chatlog [...]` (see snapshot.ts · chatlog.ts).
// Every snapshot is saved (rotating) next to the fed-state ledger: `<state>/fed-state/snapshots/` — `latest.json` is what
// OP's pulse digest and the board read; the timestamped files keep the last SNAPSHOT_KEEP for «what was it at 23:10».
import { readWaitingPolicy, syncWaitingCases, WAITING_CASE_DOMAIN, type WaitingFinding } from '../fed-state/waiting-missing.js';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { fedCandidates, judgeButlerResult, ledgerRowOf, parseTopBlockerPolicy, rankTopBlocker, topBlockerKpi, topBlockerKpiLine, topBlockerLine, type ThroughputVerdictRow, type TopLedgerRow } from '../kit/top-blocker/index.js';
import { openBlocksLine } from '../fed-state/block-clock.js';
import { lensPolicyPath } from '../op-world/world-lens.js';
import { dirname, join } from 'node:path';
import { loadLiaisonMap } from '../kit/liaison/index.js';
import { MINUTE_MS } from '../kit/kpi/index.js';
import { debug } from '../debug/log.js';
import { fedStatePath } from '../fed-state/ledger.js';
import { parseWindow } from '../fed-state/kpi.js';
import { ANOMALY_MAX_CHARS, buildFedSnapshot, formatAnomalies, formatSnapshot, type FedSnapshot, type FedSources } from './snapshot.js';
import { armHardDeadline, singleFlight, type Cached, type SingleFlightIo } from '../kit/single-flight/index.js';
import { fedSnapshotDir, readRunControl, writeAdvancedValues, type AdvancedValues, type RunControl } from './run-control.js';
import { buildChatlog, DEFAULT_CLIP, formatChatlog, type ChatlogQuery, type MailRow, type OutcomeFacts, type SeatSession } from './chatlog.js';

// 출처: a 5-minute pulse cadence × 8 h of night watch.
export const SNAPSHOT_KEEP = 96;

export function snapshotDir(root?: string): string { return fedSnapshotDir(root); }

/** Write `latest.json` (atomic) and one timestamped file; prune to the newest `keep`. Fail-open (returns false). */
export function saveSnapshot(s: FedSnapshot, dir: string = snapshotDir(), keep = SNAPSHOT_KEEP): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    const text = `${JSON.stringify(s)}\n`;
    const stamp = s.at.replace(/[:.]/g, '-');
    writeFileSync(join(dir, `snap-${stamp}.json`), text);
    const tmp = join(dir, `latest.json.${process.pid}.tmp`);
    writeFileSync(tmp, text); renameSync(tmp, join(dir, 'latest.json'));
    const files = readdirSync(dir).filter(f => /^snap-.*\.json$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) { try { unlinkSync(join(dir, f)); } catch { /* raced */ } }
    return true;
  } catch { return false; }
}

export function readLatestSnapshot(dir: string = snapshotDir()): FedSnapshot | null {
  try {
    const p = join(dir, 'latest.json');
    return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as FedSnapshot : null;
  } catch { return null; }
}

/** OP pulse digest: the latest snapshot's anomaly block (≤ maxChars), or null when there is none or it is older than
 *  `maxAgeMs` (then `stale` is true so the caller can refresh it in the background). Never throws. */
export function latestAnomalyBlock(opts: { now?: number; maxAgeMs?: number; maxChars?: number; dir?: string } = {}): { text: string | null; stale: boolean } {
  const now = opts.now ?? Date.now();
  const s = readLatestSnapshot(opts.dir);
  if (!s) return { text: null, stale: true };
  const age = now - Date.parse(s.at);
  if (!Number.isFinite(age) || age > (opts.maxAgeMs ?? 20 * 60_000)) return { text: null, stale: true };
  const text = formatAnomalies(s, opts.maxChars ?? ANOMALY_MAX_CHARS);
  return { text: text || null, stale: age > 10 * 60_000 };
}

export interface SnapshotCliDeps {
  /** COORD-PROBE-30M — the hourly federation homeostasis line (fed-auditor rollup) · default: live only when `collect` is not injected. */
  readonly homeostasis?: () => string;
  readonly collect?: (now: Date) => Promise<{ sources: FedSources; advanced?: AdvancedValues; advancedAgeMs?: number | null }>;
  readonly save?: (s: FedSnapshot) => boolean;
  readonly now?: () => Date;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  /** MAIL-DEAD-ADDRESS-GUARD ② — sync waiting-on-missing-party findings into the case ledger (default: live, on a saved run). */
  readonly syncWaitingCases?: (findings: readonly WaitingFinding[], now: Date) => void;
  /** WORK-BLOCK-CLOCK — the open-block clock sweep (default: live, on a saved run). */
  readonly syncBlockClock?: (now: Date) => unknown;
  /** WORK-STIMULUS-PULL — sweep supply holes with cross-version predecessor resolution (default: live on a saved run · none under test). */
  readonly syncSupplyHoles?: (now: Date) => unknown;
  /** JUDGE-QUEUE-HANDLER-RESULT — the judge butler's last tick (last-tick.json) · default: live on a saved run · none under test. */
  readonly judgeButlerTick?: () => unknown;
  /** OP-TURN-STATE-FIRST — rank the one top blocker of this run (default: live on a saved run · none under test). */
  readonly topBlocker?: ((snap: FedSnapshot, results: Readonly<Record<string, string | null>>, now: Date) => Pick<FedSnapshot, 'top' | 'topKpi'>) | null;
}

// ── OP-TURN-STATE-FIRST — the one top blocker (kit/top-blocker · graphs/policies/op-world.yaml top_blocker) ─────────

export const topBlockerLedgerPath = (root?: string): string => join(dirname(fedStatePath(root)), 'top-blocker.jsonl');

function readJsonlRows<T>(path: string, tailBytes?: number): T[] {
  try {
    if (!existsSync(path)) return [];
    let text = readFileSync(path, 'utf8');
    if (tailBytes && text.length > tailBytes) text = text.slice(text.length - tailBytes).replace(/^[^\n]*\n/u, '');
    return text.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } });
  } catch { return []; }
}

/** Pure: the snapshot's top-blocker lines (the line every overview tool prints first · ⊕ the KPI line). [] = none saved. */
export function topBlockerLinesOf(s: Pick<FedSnapshot, 'at' | 'top' | 'topKpi'> | null, now: Date, staleMin: number, tzOffsetMin: number = -now.getTimezoneOffset()): string[] {
  if (!s?.top) return [];
  const age = (now.getTime() - Date.parse(s.top.at)) / 60_000;
  if (!Number.isFinite(age)) return ['🎯 Top blocker: unknown (invalid snapshot time — eln fed snapshot)'];
  // An old picture still says what it saw and when, never what to do first: «unknown» said less than what was known (12-23, HQ-TICKS-FIT-THEIR-TIME).
  if (age > staleMin) return [`🎯 Top blocker: not measured now (stale snapshot, ${Math.round(age)}m old — eln fed snapshot) · it read ${s.top.route === 'none' ? 'none' : `${s.top.kind} ×${s.top.count} · owner ${s.top.owner}`}`];
  return [topBlockerLine(s.top, tzOffsetMin), ...(s.topKpi ? [topBlockerKpiLine(s.topKpi)] : [])];
}

/** The saved snapshot's top-blocker lines (latest.json) — what op world · fed kpi · fed analyze · pulse next print first. */
export function savedTopBlockerLines(opts: { now?: Date; dir?: string; policyText?: string } = {}): string[] {
  const now = opts.now ?? new Date();
  const policy = parseTopBlockerPolicy(opts.policyText ?? readPolicyText());
  const dir = opts.dir ?? snapshotDir(), saved = readLatestSnapshot(dir);
  const lines = topBlockerLinesOf(saved, now, policy.snapshotStaleMin);
  // The snapshot comes every 30 minutes and counts for 20, so «not measured» was the normal state for a third of every hour (12-23). The
  // stage table is written every 5 minutes: while the snapshot is old, its bottleneck is what this line says, with its own time.
  const old = saved?.top && !(now.getTime() - Date.parse(saved.top.at) <= policy.snapshotStaleMin * MINUTE_MS);
  const board = old ? (require('../kit/stage-capacity/live.js') as typeof import('../kit/stage-capacity/live.js')).pipelineBoard(join(dir, '../..'), now.getTime()) : null;
  return board ? [`🎯 Top blocker (stage table ${Math.max(0, Math.round((now.getTime() - Date.parse(board.at)) / MINUTE_MS))}m old): ${board.verdict.line}`, ...lines] : lines;
}

function readPolicyText(): string {
  try { return readFileSync(lensPolicyPath(), 'utf8'); } catch { return ''; }
}

interface IdleWakeReceipt {
  readonly at: string;
  readonly posted?: readonly string[];
  readonly claimed?: readonly string[];
}

function idleWakeResult(stateRoot: string, now: Date, recheckMin: number): string | null {
  const rows = readJsonlRows<IdleWakeReceipt>(join(stateRoot, 'loops', 'idle-wake.jsonl'), 512 * 1024);
  for (const row of rows.reverse()) {
    if (!row || typeof row.at !== 'string') continue;
    const age = now.getTime() - Date.parse(row.at);
    if (!(age >= 0 && age <= recheckMin * MINUTE_MS)) continue;
    const posted = Array.isArray(row.posted) ? row.posted.length : 0;
    const claimed = Array.isArray(row.claimed) ? row.claimed.length : 0;
    if (posted + claimed > 0) return `posted ${posted} · claimed ${claimed} (${row.at.slice(11, 16)}Z)`;
  }
  return null;
}

/** Live: rank from this run's snapshot ⊕ the pulse's last throughput verdict ⊕ the handler results; append the episode
 *  ledger (pruned to ledger_keep) and compute the KPI. Fail-soft: null fields on any fault. */
export function liveTopBlocker(snap: FedSnapshot, results: Readonly<Record<string, string | null>>, now: Date, roots: { fedRoot?: string; instanceRoot?: string; policyText?: string } = {}): Pick<FedSnapshot, 'top' | 'topKpi'> {
  try {
    const policy = parseTopBlockerPolicy(roots.policyText ?? readPolicyText());
    let instanceRoot = roots.instanceRoot;
    if (!instanceRoot) {
      try { instanceRoot = (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot(); } catch { instanceRoot = undefined; }
    }
    const tp = instanceRoot ? readJsonlRows<ThroughputVerdictRow>(join(instanceRoot, 'loops', 'throughput-controller.jsonl'), 512 * 1024).filter(r => typeof r.verdict === 'string').at(-1) ?? null : null;
    const ledger = topBlockerLedgerPath(roots.fedRoot);
    const rows = readJsonlRows<TopLedgerRow>(ledger);
    const ob = snap.openBlocks ?? null;
    const stateRoot = roots.instanceRoot ?? process.env.ELANOUS_STATE_DIR ?? instanceRoot;
    const handlerResults = { 'idle-wake': stateRoot ? idleWakeResult(stateRoot, now, policy.recheckMin) : null, ...results };
    const top = rankTopBlocker(fedCandidates({ anomalies: snap.anomalies, openBlocks: ob && ob.total > 0 ? { total: ob.total, byOn: ob.byOn, line: openBlocksLine(ob) } : null, throughput: tp, results: handlerResults }, policy, now), policy, rows, now, loadLiaisonMap());
    const next = [...rows, ledgerRowOf(top)];
    mkdirSync(dirname(ledger), { recursive: true });
    if (Number.isFinite(policy.ledgerKeep) && next.length > policy.ledgerKeep) {
      const tmp = `${ledger}.${process.pid}.tmp`;
      writeFileSync(tmp, next.slice(-policy.ledgerKeep).map(r => JSON.stringify(r)).join('\n') + '\n'); renameSync(tmp, ledger);
    } else appendFileSync(ledger, `${JSON.stringify(ledgerRowOf(top))}\n`);
    const kpi = Number.isFinite(policy.kpiWindowH) ? topBlockerKpi(next, now, policy.kpiWindowH) : null;
    debug.log('fed.observe', 'top-blocker', { kind: top.kind, owner: top.owner, why: top.why, route: top.route, handler: top.handler, count: top.count, candidates: top.candidates, kpiClosed: kpi?.closed ?? null, kpiAuto: kpi?.closedAuto ?? null });
    return { top, topKpi: kpi };
  } catch (e) {
    debug.log('fed.observe', 'top-blocker-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' });
    return { top: null, topKpi: null };
  }
}

/** The live case sync: case ledger under the state root · owner = the waiter's coordinator (federation ladder) · mail via the
 *  msg store (idempotent by provenance key). Fail-soft: the anomaly is already in the snapshot. */
export function liveSyncWaitingCases(findings: readonly WaitingFinding[], now: Date): void {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return; // a test never writes the live ledgers
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
    const { liveHandParentOf } = require('../kit/mail-route/hand-cells.js') as typeof import('../kit/mail-route/hand-cells.js');
    const { MsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const parentOf = liveHandParentOf();
    const policy = readWaitingPolicy();
    const store = new MsgStore();
    try {
      syncWaitingCases(findings, { stateRoot: elanousStateRoot(), now, policy, coordinatorOf: (seat) => parentOf?.(seat) ?? null,
        post: (key, to, body) => { try { return store.appendWithProvenance({ from: policy.sender, to, kind: 'alert', intent: 'alert', body, refs: [`case:${WAITING_CASE_DOMAIN}`] }, key).id; } catch { return null; } } });
    } finally { store.close(); }
  } catch (e) { debug.log('fed.observe', 'waiting-cases-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
}

/** A TERM at `now` is the run's own hard deadline when it came at or after `deadlineMs` from `armedAt` (taken before the watchdog spawned). */
export function isOwnDeadlineTerm(armedAt: number, now: number, deadlineMs: number): boolean { return now - armedAt >= deadlineMs; }

export interface SnapshotFlight {
  readonly policy: RunControl;
  readonly io?: SingleFlightIo;
  readonly lockDir?: string;
  /** arm the hard deadline (default: live) · null = none */
  readonly armDeadline?: ((deadlineMs: number, graceMs: number) => () => void) | null;
  readonly saveAdvanced?: (v: AdvancedValues) => boolean;
}

/**
 * FED-SNAPSHOT-SINGLE-FLIGHT — `eln fed snapshot [--advanced]`: a fresh saved snapshot (fed-observe.yaml cacheTtlSeconds ·
 * light accepts either mode, --advanced only an advanced one) is served as is; else ONE run per state root (lock), a second
 * caller waits for it or gets the last one with its age; every run has a hard wall-clock cap (kit/single-flight).
 * `--no-save` and injected collectors (tests · sims) run directly, as before.
 */
export async function runFedSnapshotCli(opts: { json?: boolean; anomalies?: boolean; save?: boolean; quiet?: boolean; all?: boolean; advanced?: boolean }, deps: SnapshotCliDeps & { flight?: SnapshotFlight | null } = {}): Promise<number> {
  const advanced = opts.advanced === true;
  const flight = deps.flight !== undefined ? deps.flight : deps.collect || opts.save === false ? null : { policy: readRunControl() };
  if (!flight) return runFedSnapshotOnce(opts, deps);
  // The clock starts BEFORE the watchdog is spawned: its TERM comes ≥ deadlineMs after its own start (it sleeps whole seconds,
  // ceil(deadlineMs / 1000) of them), so it is always ≥ deadlineMs after armedAt — the own-deadline test below can't misread it.
  // Monotonic clock (performance.now): a wall-clock step back can't make the own TERM look early.
  const armedAt = performance.now();
  const disarmDog = flight.armDeadline === null ? () => {} : (flight.armDeadline ?? armHardDeadline)(flight.policy.deadlineMs, flight.policy.graceMs);
  // FED-OBSERVE-TRIGGER-FAIL: the watchdog's TERM used to end the run silently (no stdout · no stderr) — the graph step then had
  // no reason to show. A live run (default deadline) says why on stderr before it exits 124 (the timeout convention).
  // A TERM from elsewhere (the caller's own timeout) before the deadline is named as such — not mistaken for the deadline.
  const onTerm = flight.armDeadline === undefined ? (): void => {
    const now = performance.now();
    const s = Math.round((now - armedAt) / 1000);
    const mine = isOwnDeadlineTerm(armedAt, now, flight.policy.deadlineMs);
    try {
      writeSync(2, mine ? `fed snapshot: hard deadline ${Math.round(flight.policy.deadlineMs / 1000)}s reached — run killed (fed-observe.yaml hardDeadlineSeconds)\n`
        : `fed snapshot: terminated by SIGTERM after ${s}s (before the ${Math.round(flight.policy.deadlineMs / 1000)}s hard deadline)\n`);
    } catch { /* stderr gone */ }
    process.exit(mine ? 124 : 143);
  } : null;
  if (onTerm) process.once('SIGTERM', onTerm);
  const disarm = (): void => { disarmDog(); if (onTerm) process.removeListener('SIGTERM', onTerm); };
  try {
    const dir = flight.lockDir ?? snapshotDir();
    const read = (): Cached<FedSnapshot> | null => {
      const s = readLatestSnapshot(dir);
      if (!s || (advanced && s.mode !== 'advanced')) return null;
      return { at: Date.parse(s.at), value: s };
    };
    let printed = false;
    const r = await singleFlight(join(dir, advanced ? 'snapshot-advanced.lock' : 'snapshot.lock'), flight.policy, read, async () => {
      printed = true;
      await runFedSnapshotOnce(opts, { ...deps, ...(flight.saveAdvanced ? { saveAdvanced: flight.saveAdvanced } : {}), ...(deps.save ? {} : { save: (x: FedSnapshot) => saveSnapshot(x, dir) }) });
      return readLatestSnapshot(dir);
    }, flight.io);
    if (printed) return 0;
    const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
    if (r.source === 'busy' || !r.value) { err(`fed snapshot: another run is in progress and no saved snapshot exists yet — try again shortly`); return 0; }
    const ageS = Math.round(r.ageMs / 1000);
    debug.log('fed.observe', 'snapshot-reused', { source: r.source, ageS, advanced });
    if (r.source === 'stale') err(`fed snapshot: another run is still in progress — showing the last saved snapshot (${ageS}s old)`);
    printSnapshot(r.value, true, opts, deps, new Date(), { source: r.source, ageS });
    return 0;
  } finally { disarm(); }
}

function printSnapshot(snap: FedSnapshot, saved: boolean, opts: { json?: boolean; anomalies?: boolean; quiet?: boolean; all?: boolean }, deps: SnapshotCliDeps, now: Date, reused?: { source: string; ageS: number }): void {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  if (opts.quiet) return;
  const cached = reused ? { cached: reused } : {};
  if (opts.anomalies) {
    if (opts.json) out(JSON.stringify({ at: snap.at, saved, anomalies: snap.anomalies, unmeasured: snap.unmeasured, ...cached }));
    else out(formatAnomalies(snap) || `[fed snapshot ${snap.at}] no anomalies${snap.unmeasured.length ? ` (unmeasured: ${snap.unmeasured.join(' · ')})` : ''}`);
    return;
  }
  const head = snap.top ? `${topBlockerLinesOf(snap, now, Number.POSITIVE_INFINITY).join('\n')}\n` : '';
  const note = reused ? `(saved snapshot reused · ${reused.ageS}s old · ${reused.source})\n` : '';
  const homeostasis = homeostasisLineOf(deps);
  out(opts.json ? JSON.stringify({ ...snap, saved, ...cached, ...(homeostasis ? { homeostasis } : {}) }) : `${note}${head}${formatSnapshot(snap, { all: opts.all === true })}${homeostasis ? `\n${homeostasis}` : ''}`);
}

/** COORD-PROBE-30M: the fed-auditor's hourly rollup line (`<state>/loop-agents/fed-auditor/homeostasis/rollup.json`) · '' = none. */
function homeostasisLineOf(deps: SnapshotCliDeps): string {
  try {
    if (deps.homeostasis) return deps.homeostasis();
    if (deps.collect) return '';
    const { homeostasisRollupLine } = require('../kit/coord-homeostasis/live.js') as typeof import('../kit/coord-homeostasis/live.js');
    const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
    return homeostasisRollupLine(elanousStateRoot());
  } catch { return ''; }
}

async function runFedSnapshotOnce(opts: { json?: boolean; anomalies?: boolean; save?: boolean; quiet?: boolean; all?: boolean; advanced?: boolean }, deps: SnapshotCliDeps & { saveAdvanced?: (v: AdvancedValues) => boolean } = {}): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const advanced = opts.advanced === true;
  const collect = deps.collect ?? (async (n: Date) => (await import('./sources-live.js')).collectFedSources(n, { advanced }));
  const started = Date.now();
  const collected = await collect(now) as { sources: FedSources; advanced?: AdvancedValues; advancedAgeMs?: number | null };
  const { sources } = collected;
  // The mode is stamped when the collector says which it ran (the live one does · a recorded/sim collector keeps the old shape).
  const light = 'advancedAgeMs' in collected;
  let snap: FedSnapshot = { ...buildFedSnapshot(sources), ...(collected.advanced ? { mode: 'advanced' as const } : {}),
    ...(light ? { mode: 'light' as const, advancedAgeMin: collected.advancedAgeMs === null || collected.advancedAgeMs === undefined ? null : Math.round(collected.advancedAgeMs / 60_000) } : {}) };
  if (advanced && collected.advanced && opts.save !== false) (deps.saveAdvanced ?? writeAdvancedValues)(collected.advanced);
  // The handlers run first (they are the prescriptions), then the top blocker reads their results, then the snapshot is saved
  // with it — so every overview tool reads one line from one latest.json (OP-TURN-STATE-FIRST).
  const results: Record<string, string | null> = {};
  if (opts.save !== false) {
    const findings = snap.waitingMissing ?? [];
    try {
      (deps.syncWaitingCases ?? liveSyncWaitingCases)(findings, now);
      results['waiting-cases'] = findings.length ? `${findings.length} case(s) synced to the waiter's coordinator (SLA → OP)` : null;
    } catch (e) { debug.log('fed.observe', 'waiting-cases-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
  }
  const underTest = process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test';
  // WORK-BLOCK-CLOCK — the unanswered-block sweep (case → climb → release) rides the same saved run (fail-soft).
  if (opts.save !== false) {
    try {
      const r = (deps.syncBlockClock ?? (await import('../fed-state/block-clock.js')).liveSyncBlockClock)(now) as { opened?: unknown[]; escalated?: unknown[]; released?: unknown[]; resolved?: unknown[] } | null | undefined;
      const len = (x: unknown[] | undefined) => (Array.isArray(x) ? x.length : 0);
      results['block-clock'] = r && typeof r === 'object' ? `sweep opened ${len(r.opened)} · escalated ${len(r.escalated)} · released ${len(r.released)} · resolved ${len(r.resolved)} (work-pull.yaml block.clock)` : null;
    }
    catch (e) { debug.log('fed.observe', 'block-clock-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
    // JUDGE-QUEUE-HANDLER-RESULT — the judge-queue prescription = the judge butler's own tick (op-world.yaml top_blocker handler).
    try {
      const read = deps.judgeButlerTick ?? (!underTest ? () => {
        const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
        return JSON.parse(readFileSync(join(effectiveInstanceRoot(), 'loop-agents', 'judge-butler', 'last-tick.json'), 'utf8')) as unknown;
      } : null);
      const r = read ? judgeButlerResult(read(), now, 30) : null;
      if (r) results['judge-butler'] = r;
    }
    catch (e) { debug.log('fed.observe', 'judge-butler-result-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
    // WORK-STIMULUS-PULL — sweep cross-version-aware supply holes once per saved fed snapshot (fail-soft).
    try {
      const sweep = deps.syncSupplyHoles ?? (!underTest ? (await import('../kit/work-pull/board-walk-live.js')).liveSyncSupplyHoles : null);
      const r = sweep?.(now) as { holes?: unknown[]; opened?: unknown[]; resolved?: unknown[] } | null | undefined;
      if (r && typeof r === 'object') {
        const len = (x: unknown[] | undefined) => (Array.isArray(x) ? x.length : 0);
        results['supply-holes'] = `holes ${len(r.holes)} · opened ${len(r.opened)} · resolved ${len(r.resolved)} (work-pull.yaml stimulus.supply_hole)`;
      }
    }
    catch (e) { debug.log('fed.observe', 'supply-holes-failed', { error: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
  }
  const rank = deps.topBlocker === undefined ? (opts.save !== false && !underTest ? liveTopBlocker : null) : deps.topBlocker;
  if (rank) snap = { ...snap, ...rank(snap, results, now) };
  const saved = opts.save === false ? false : (deps.save ?? saveSnapshot)(snap);
  debug.log('fed.observe', 'snapshot', { seats: snap.seats.length, anomalies: snap.anomalies.length, red: snap.anomalies.filter(a => a.severity === 'red').length,
    unmeasured: snap.unmeasured, saved, ms: Date.now() - started });
  // A save failure is visible (stderr, even with --quiet) and in --json; the printed snapshot still goes out.
  if (opts.save !== false && !saved) (deps.err ?? ((l: string) => process.stderr.write(`${l}\n`)))(`fed snapshot: not saved to ${snapshotDir()} (write failed) — the pulse digest keeps the previous snapshot`);
  printSnapshot(snap, saved, opts, deps, now);
  return 0;
}

export interface ChatlogCliOpts { since?: string; turns?: string; seat?: string; grep?: string; json?: boolean; clip?: string; mail?: boolean; maxBytes?: string }
export interface ChatlogCliDeps {
  readonly collect?: (input: { now: Date; sinceMs: number; maxBytes: number }) => Promise<{ sessions: SeatSession[]; mails: MailRow[]; facts: OutcomeFacts; unmeasured: string[] }>;
  readonly now?: () => Date;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
}

const wholeNumber = (v: string | undefined, name: string): number | null => {
  if (v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a whole number ≥ 0 (got ${v})`);
  return n;
};

export async function runFedChatlogCli(opts: ChatlogCliOpts, deps: ChatlogCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  const now = (deps.now ?? (() => new Date()))();
  let q: ChatlogQuery; let maxBytes: number;
  try {
    const turns = wholeNumber(opts.turns, 'turns');
    const sinceWin = opts.since ? parseWindow(opts.since) : turns === null ? parseWindow('30m') : null;
    const clip = wholeNumber(opts.clip, 'clip') ?? DEFAULT_CLIP;
    maxBytes = (wholeNumber(opts.maxBytes, 'max-bytes') ?? 0) || (sinceWin !== null && sinceWin > 6 * 3_600_000 ? 32 : 8) * 1024 * 1024;
    const seats = opts.seat ? new Set(opts.seat.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)) : null;
    q = { now: now.getTime(), since: sinceWin === null ? null : now.getTime() - sinceWin, turns, seats, grep: opts.grep?.trim() || null, clip, mail: opts.mail !== false };
  } catch (e) { err(`fed chatlog: ${(e as Error).message}`); return 2; }
  const collect = deps.collect ?? (async (input: { now: Date; sinceMs: number; maxBytes: number }) => (await import('./sources-live.js')).collectChatSources(input));
  // --turns alone: mails of the last day (the window is narrowed to the shown turns afterwards).
  const src = await collect({ now, sinceMs: q.since ?? now.getTime() - 24 * 3_600_000, maxBytes });
  const entries = buildChatlog(src.sessions, src.mails, q, src.facts);
  debug.log('fed.observe', 'chatlog', { entries: entries.length, sessions: src.sessions.length, mails: src.mails.length, unmeasured: src.unmeasured });
  if (opts.json) { out(JSON.stringify({ at: now.toISOString(), entries, unmeasured: src.unmeasured })); return 0; }
  out(`fed chatlog ${q.since === null ? `last ${q.turns} turn(s)/seat (mails: last 24h)` : `since ${new Date(q.since).toISOString()}`} · ${src.sessions.length} seat sessions · ${entries.filter(e => e.type === 'turn').length} turns · ${entries.filter(e => e.type === 'mail').length} mails${src.unmeasured.length ? ` · unmeasured: ${src.unmeasured.slice(0, 6).join(' · ')}` : ''}`);
  for (const line of formatChatlog(entries)) out(line);
  return 0;
}
