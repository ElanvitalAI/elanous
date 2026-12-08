/**
 * TRIGGER-TICK-NONBLOCKING (0.4.3 · 대표 12-01) — the registry tick never waits for a graph run.
 *
 * S: one `eln loop trigger tick` awaited every graph it fired (Promise.allSettled over rows). On 12-01 20:4x the land graph ran
 *    9 min inside the tick → the nexus beat skipped («in flight»), the 2-min crontab safety net stacked 5 ticks, `trigger-tick`
 *    went DEAD and every other trigger (judge butler · gate desk …) stopped with it. A rail swap of the install at the same time
 *    made `current/…/graphs/triggers/gate-desk.yaml` vanish for a moment → two ENOENT failures counted as attempts.
 * C: the tick must only judge and launch (seconds). A run lives in its own detached process with a launch ledger row; the next
 *    tick collects the outcome. Each run has a timeout (YAML) after which the exact PID (its process group) is stopped and the
 *    window records an exception. The graph file is resolved once per tick against the pinned install (realpath → versions/<sha>);
 *    a missing file defers the window to the next tick instead of failing it.
 * A: this module = the launch ledger (graph_trigger_launches in the registry db) ⊕ the timeout policy ⊕ the pinned root ⊕ the
 *    live launcher (spawnElanous detached) ⊕ the child body (`eln loop trigger run-launch <runId>`) ⊕ per-trigger lag rows.
 *
 * 세 얼굴: 관측 = launch rows (pid · pid start · started_at · ended) ⊕ `run-launched` / `run-collected` / `run-timeout` / `deferred`
 *          tick events ⊕ `triggerLagRows` (watchers-check facts) / 판단 근거 = graphs/policies/trigger-registry.yaml `run_timeout:`
 *          / 수복과 인계 = timeout → exact process-group stop → exception card to the trigger owner; lost runner → the window fails
 *          through the registry's retry ladder; missing graph file → deferred to the next tick.
 */
import type { Database } from 'bun:sqlite';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { graphDigest, resultFingerprint, warnMemo } from './trigger-memo.js';
import { stableTriggerFile } from './trigger-install-paths.js';

export type LaunchStatus = 'running' | 'done' | 'failed' | 'killed' | 'lost';

export interface LaunchRow {
  runId: string;
  graphId: string;
  window: string;
  attempt: number;
  launchKey: string;
  graphPath: string;
  pid: number | null;
  pidStartedAt: string | null;
  startedAt: string;
  timeoutSec: number;
  status: LaunchStatus;
  endedAt: string | null;
  error: string | null;
  inputJson: string;
}

export function ensureLaunchTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_launches (
    run_id TEXT PRIMARY KEY,
    graph_id TEXT NOT NULL,
    window TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    launch_key TEXT NOT NULL,
    graph_path TEXT NOT NULL,
    pid INTEGER,
    pid_started_at TEXT,
    started_at TEXT NOT NULL,
    timeout_sec INTEGER NOT NULL,
    status TEXT NOT NULL,
    ended_at TEXT,
    error TEXT,
    result_fp TEXT,
    input_json TEXT NOT NULL
  )`);
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'result_fp'").get()) {
    try { db.exec('ALTER TABLE graph_trigger_launches ADD COLUMN result_fp TEXT'); }
    catch (error) {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'result_fp'").get()) warnMemo(error);
    }
  }
  // MEMO-GRAPH-DIGEST (review #43832): the graph file's content digest at launch — any later content change is an edit,
  // whatever its mtime (kept, moved back or forward).
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'graph_hash'").get()) {
    try { db.exec('ALTER TABLE graph_trigger_launches ADD COLUMN graph_hash TEXT'); }
    catch (error) {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'graph_hash'").get()) warnMemo(error);
    }
  }
  // MEMO-GRAPH-MTIME (review #43832): the graph file's mtime at launch — a moved mtime (forward or back) is an edit too.
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'graph_mtime'").get()) {
    try { db.exec('ALTER TABLE graph_trigger_launches ADD COLUMN graph_mtime REAL'); }
    catch (error) {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'graph_mtime'").get()) warnMemo(error);
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_graph ON graph_trigger_launches (graph_id, status)');
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_recent ON graph_trigger_launches (graph_id, started_at)');
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_memo ON graph_trigger_launches (graph_id, started_at) WHERE ended_at IS NOT NULL');
  // One OPEN launch per (trigger, window, attempt): a racing tick inserts nothing; a manual re-arm after the run ended may launch again.
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS graph_trigger_launches_open_key ON graph_trigger_launches (launch_key) WHERE status = 'running'");
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_memo_alarms (
    graph_id TEXT NOT NULL, result_fp TEXT NOT NULL, PRIMARY KEY (graph_id, result_fp)
  )`);
}

function launchFrom(r: Record<string, unknown>): LaunchRow {
  return { runId: String(r.run_id), graphId: String(r.graph_id), window: String(r.window), attempt: Number(r.attempt), launchKey: String(r.launch_key),
    graphPath: String(r.graph_path), pid: r.pid === null || r.pid === undefined ? null : Number(r.pid), pidStartedAt: (r.pid_started_at as string | null) ?? null,
    startedAt: String(r.started_at), timeoutSec: Number(r.timeout_sec), status: String(r.status) as LaunchStatus, endedAt: (r.ended_at as string | null) ?? null,
    error: (r.error as string | null) ?? null, inputJson: String(r.input_json) };
}

/** The launch key: one launch per (trigger, window, attempt) — a second tick racing the same claim inserts nothing. */
export const launchKeyOf = (graphId: string, window: string, attempt: number): string => `${graphId}@${window}#${attempt}`;

/** Idempotent claim of one launch. False = this (trigger, window, attempt) was already launched. */
export function claimLaunch(db: Database, row: Omit<LaunchRow, 'pid' | 'pidStartedAt' | 'status' | 'endedAt' | 'error'>): boolean {
  ensureLaunchTable(db);
  const graphHash = graphDigest(row.graphPath);
  const graphMtime = statSync(row.graphPath, { throwIfNoEntry: false })?.mtimeMs ?? null;
  return db.query(`INSERT OR IGNORE INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, input_json, graph_hash, graph_mtime)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`).run(row.runId, row.graphId, row.window, row.attempt, row.launchKey, row.graphPath, row.startedAt,
    Math.round(row.timeoutSec), row.inputJson, graphHash, graphMtime).changes === 1;
}

export function recordLaunchPid(db: Database, runId: string, pid: number, pidStartedAt: string): void {
  db.query('UPDATE graph_trigger_launches SET pid = ?, pid_started_at = ? WHERE run_id = ?').run(pid, pidStartedAt, runId);
}

/** Close a launch once (only a `running` row moves): the child's own report, the collector's lost/killed verdict. */
export function finishLaunch(db: Database, runId: string, status: Exclude<LaunchStatus, 'running'>, at: string, error?: string | null, resultFp?: string): boolean {
  ensureLaunchTable(db);
  const errorText = error ? error.slice(0, 500) : null;
  try {
    return db.transaction(() => {
      const finished = db.query<{ graph_id: string }, [string, string, string | null, string | null, string]>(
        "UPDATE graph_trigger_launches SET status = ?, ended_at = ?, error = ?, result_fp = ? WHERE run_id = ? AND status = 'running' RETURNING graph_id")
        .get(status, at, errorText, resultFp ?? null, runId);
      if (!finished) return false;
      db.query('DELETE FROM graph_trigger_memo_alarms WHERE graph_id = ? AND result_fp IS NOT ?')
        .run(finished.graph_id, status === 'failed' ? resultFp ?? null : null);
      return true;
    })();
  } catch (err) { warnMemo(err); }
  return db.query(`UPDATE graph_trigger_launches SET status = ?, ended_at = ?, error = ? WHERE run_id = ? AND status = 'running'`)
    .run(status, at, errorText, runId).changes === 1;
}

export function readLaunch(db: Database, runId: string): LaunchRow | null {
  ensureLaunchTable(db);
  const r = db.query('SELECT * FROM graph_trigger_launches WHERE run_id = ?').get(runId) as Record<string, unknown> | null;
  return r ? launchFrom(r) : null;
}

export function listLaunches(db: Database, options: { graphId?: string; limit?: number } = {}): LaunchRow[] {
  ensureLaunchTable(db);
  const rows = (options.graphId
    ? db.query('SELECT * FROM graph_trigger_launches WHERE graph_id = ? ORDER BY started_at DESC LIMIT ?').all(options.graphId, options.limit ?? 50)
    : db.query('SELECT * FROM graph_trigger_launches ORDER BY started_at DESC LIMIT ?').all(options.limit ?? 200)) as Record<string, unknown>[];
  return rows.map(launchFrom);
}

/** Open rows only, with no history/listing limit on admission. */
export function openLaunches(db: Database): LaunchRow[] {
  ensureLaunchTable(db);
  return (db.query("SELECT * FROM graph_trigger_launches WHERE status = 'running'").all() as Record<string, unknown>[]).map(launchFrom);
}

// ── launch policy ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface RunTimeoutPolicy { defaultSec: number; perGraph: Readonly<Record<string, number>>; lagWarnSec: number; deferSec: number; hqMax: number }

/** Pure: the trigger-registry pack text → its launch policy. Throws on a missing / non-positive value. */
export function parseRunTimeoutPolicy(text: string): RunTimeoutPolicy {
  const y = (parseYaml(text) ?? {}) as { version?: unknown; run_timeout?: Record<string, unknown>; run_concurrency?: { hq_max?: unknown } };
  if (y.version !== 1) throw new Error('trigger-registry policy: version must be 1');
  const block = y.run_timeout;
  if (!block || typeof block !== 'object') throw new Error('trigger-registry policy: run_timeout block is required');
  const pos = (v: unknown, key: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`trigger-registry policy: run_timeout.${key} must be a positive number`);
    return v;
  };
  const per: Record<string, number> = {};
  const raw = block.per_graph ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('trigger-registry policy: run_timeout.per_graph must be a map');
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) per[id] = pos(v, `per_graph.${id}`);
  const defaultSec = pos(block.default_sec, 'default_sec');
  const hqMax = y.run_concurrency?.hq_max;
  if (typeof hqMax !== 'number' || !Number.isSafeInteger(hqMax) || hqMax <= 0) {
    throw new Error('trigger-registry policy: run_concurrency.hq_max must be a positive integer');
  }
  return { hqMax, defaultSec, perGraph: per, lagWarnSec: pos(block.lag_warn_sec, 'lag_warn_sec'),
    deferSec: pos(block.defer_sec, 'defer_sec') };
}

export function loadRunTimeoutPolicy(path = resolve(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml')): RunTimeoutPolicy {
  return parseRunTimeoutPolicy(readFileSync(path, 'utf8'));
}

/**
 * The kill cap for one run (TRIGGER-RUN-CAP-DEADLINE): a per_graph entry is authoritative (it may be shorter on purpose — gate-desk);
 * otherwise the graph's own declared goal_deadline_min wins over the default when it is longer — a 70-min repair is never cut at 20 min.
 */
export const runTimeoutSec = (policy: RunTimeoutPolicy, graphId: string, goalDeadlineMin?: number): number => {
  const listed = policy.perGraph[graphId];
  if (listed !== undefined) return listed;
  const declared = typeof goalDeadlineMin === 'number' && Number.isFinite(goalDeadlineMin) && goalDeadlineMin > 0 ? Math.round(goalDeadlineMin * 60) : 0;
  return Math.max(policy.defaultSec, declared);
};

// ── pinned install root ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Resolve the package root ONCE per tick to the real directory behind it (an install's `current` symlink → versions/<sha>).
 * Null = the root does not resolve right now (a rail swap between unlink and link) — the caller defers launches, never throws.
 */
export function pinRoot(root: string, real: (p: string) => string = realpathSync): string | null {
  try { return real(root); } catch { return null; }
}

/** Resolve shipped graph paths against the build selected for this tick. External graph paths keep their own root. */
export function pinnedGraphPath(pinned: string, file: string): string {
  const stable = stableTriggerFile(file, pinned);
  return isAbsolute(stable) ? stable : join(pinned, stable);
}

// ── live launcher ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface LaunchedProcess { pid: number; pidStartedAt: string }

/** Is the recorded runner still the same process (pid ⊕ start time within tolerance)? */
export function launchAlive(pid: number | null, pidStartedAt: string | null, startMs: (pid: number) => number | null, toleranceMs: number): boolean {
  if (pid === null || !Number.isSafeInteger(pid) || pid <= 0 || !pidStartedAt) return false;
  const recorded = Date.parse(pidStartedAt);
  if (!Number.isFinite(recorded)) return false;
  try {
    const actual = startMs(pid);
    return actual !== null && Math.abs(actual - recorded) <= toleranceMs;
  } catch { return false; }
}

/**
 * Detached child `eln loop trigger run-launch <runId> --state-root <dir>` from the pinned package (its bin and cwd), never awaited.
 * The child is its own process group leader, so a timeout stops the run and its cmd children as one group.
 */
export async function spawnRunLaunch(pinned: string, stateRoot: string, runId: string): Promise<LaunchedProcess> {
  const { spawnElanous } = await import('../instance/spawn-elanous.js');
  const { psProcessStartMs } = await import('../harness/harness-stop.js');
  const child = spawnElanous(['loop', 'trigger', 'run-launch', runId, '--state-root', stateRoot],
    { bin: join(pinned, 'bin', 'elanous.mjs'), cwd: pinned, detached: true, stdio: 'ignore' });
  child.unref();
  const pid = child.pid;
  if (!pid) throw new Error('run-launch child has no pid');
  let started: number | null = null;
  for (let i = 0; i < 25 && started === null; i++) { started = psProcessStartMs(pid); if (started === null) await Bun.sleep(20); }
  return { pid, pidStartedAt: new Date(started ?? Date.now()).toISOString() };
}

export interface StopLaunchContext {
  readonly stateRoot: string;
  readonly graphId: string;
  readonly runId: string;
  /** Optional SIGTERM->SIGKILL grace override for tests (default 5000ms, matching runner NODE_KILL_GRACE_MS). */
  readonly killGraceMs?: number;
}

export interface ActiveGraphNodeRef {
  readonly nodeId: string;
  readonly pid: number;
  readonly pidStartedAt: string;
}

function safeRunSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/gu, '_');
}

/** Read active detached shell node PID recorded in `<stateRoot>/graph-runs/<graphId>/<runId>.json` (fail-closed on symlink/corrupt/unverified). */
export function readActiveGraphNode(stateRoot: string, graphId: string, runId: string): ActiveGraphNodeRef | null {
  try {
    const runsDir = join(stateRoot, 'graph-runs');
    const graphDir = join(runsDir, safeRunSegment(graphId));
    const file = join(graphDir, `${safeRunSegment(runId)}.json`);
    if (!existsSync(file)) return null;
    if (lstatSync(runsDir).isSymbolicLink() || lstatSync(graphDir).isSymbolicLink() || lstatSync(file).isSymbolicLink()) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { activeNode?: { nodeId?: unknown; pid?: unknown; pidStartedAt?: unknown } };
    const node = parsed?.activeNode;
    if (!node || typeof node.pid !== 'number' || !Number.isSafeInteger(node.pid) || node.pid <= 1) return null;
    if (typeof node.pidStartedAt !== 'string' || !node.pidStartedAt || node.pidStartedAt === 'unverified') return null;
    return { nodeId: typeof node.nodeId === 'string' ? node.nodeId : 'unknown', pid: node.pid, pidStartedAt: node.pidStartedAt };
  } catch {
    return null;
  }
}

/** Stop the detached cmd-node process group recorded in the graph-run ledger (identity-verified; reused PID is never signaled). */
export function stopActiveGraphNode(
  stateRoot: string,
  graphId: string,
  runId: string,
  startMs: (pid: number) => number | null,
  toleranceMs: number,
  kill: (pid: number, signal: NodeJS.Signals) => void = (p, s) => process.kill(p, s),
  killGraceMs = 5_000, // 출처: src/graph-runner/runner.ts NODE_KILL_GRACE_MS (SIGTERM -> SIGKILL grace)
): { readonly signaled: boolean; readonly pid?: number; readonly detail: string | null } {
  const node = readActiveGraphNode(stateRoot, graphId, runId);
  if (!node) return { signaled: false, detail: null };
  if (!launchAlive(node.pid, node.pidStartedAt, startMs, toleranceMs)) {
    return { signaled: false, pid: node.pid, detail: `active node pid ${node.pid} already gone` };
  }
  const sendGroup = (sig: NodeJS.Signals): string => {
    try { kill(-node.pid, sig); return `${sig} active node group ${node.pid}`; }
    catch {
      try { kill(node.pid, sig); return `${sig} active node pid ${node.pid}`; }
      catch (error) { return `stop active node pid ${node.pid} failed: ${error instanceof Error ? error.message : String(error)}`; }
    }
  };
  const detail = sendGroup('SIGTERM');
  if (killGraceMs > 0) {
    const timer = setTimeout(() => {
      if (launchAlive(node.pid, node.pidStartedAt, startMs, toleranceMs)) {
        sendGroup('SIGKILL');
      }
    }, killGraceMs);
    timer.unref?.();
  }
  return { signaled: true, pid: node.pid, detail };
}

/**
 * Stop exactly the recorded runner AND (TRIGGER-TIMEOUT-KILL-REACH) any detached graph cmd-node
 * process group it spawned, after re-checking each PID's start time so a reused PID is never touched.
 */
export function stopLaunch(
  pid: number,
  pidStartedAt: string,
  startMs: (pid: number) => number | null,
  toleranceMs: number,
  kill: (pid: number, signal: NodeJS.Signals) => void = (p, s) => process.kill(p, s),
  context?: StopLaunchContext,
): string {
  const parts: string[] = [];
  const active = context
    ? stopActiveGraphNode(context.stateRoot, context.graphId, context.runId, startMs, toleranceMs, kill, context.killGraceMs)
    : null;
  if (launchAlive(pid, pidStartedAt, startMs, toleranceMs)) {
    try { kill(-pid, 'SIGTERM'); parts.push(`SIGTERM process group ${pid}`); }
    catch {
      try { kill(pid, 'SIGTERM'); parts.push(`SIGTERM pid ${pid}`); }
      catch (error) { parts.push(`stop pid ${pid} failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  } else {
    parts.push(`pid ${pid} already gone`);
  }
  if (active?.signaled && active.detail && active.pid !== pid) {
    parts.push(active.detail);
  }
  return parts.join(' + ');
}

// ── child body ───────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * `eln loop trigger run-launch <runId>`: read the launch row, run the graph in this process, report done/failed on the row.
 * The tick that launched it is long gone; the next tick reads the row (collect).
 * TRIGGER-TIMEOUT-KILL-REACH: catches SIGTERM/SIGINT and aborts the graph AbortController so detached bash cmd nodes
 * (which lead their own process groups) receive SIGTERM -> SIGKILL via realRunBash's stopGroup instead of surviving orphaned.
 */
export async function runLaunchChild(
  db: Database,
  runId: string,
  stateRoot: string,
  run?: (graphPath: string, input: unknown, runId: string, signal?: AbortSignal) => Promise<{ status: string; error?: string }>,
  now = () => new Date(),
): Promise<{ status: string; error?: string }> {
  const launch = readLaunch(db, runId);
  if (!launch) throw new Error(`no launch row for run ${runId}`);
  if (launch.status !== 'running') return { status: launch.status, ...(launch.error ? { error: launch.error } : {}) };
  const controller = new AbortController();
  const onSignal = (sig: NodeJS.Signals): void => {
    if (!controller.signal.aborted) controller.abort(sig);
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  let result: { status: string; error?: string };
  let resultFp: string | undefined;
  try {
    if (!existsSync(launch.graphPath)) throw new Error(`graph file missing: ${launch.graphPath}`);
    const input = JSON.parse(launch.inputJson) as unknown;
    result = await (run ?? (async (graphPath, inp, id, signal) => {
      const { runGraph } = await import('../graph-runner/runner.js');
      const state = await runGraph(graphPath, {
        input: inp as Record<string, unknown>,
        runId: id,
        quiet: true,
        ...(signal ? { signal } : {}),
        deps: { root: stateRoot },
      });
      try {
        const { triggerDeclDefaults } = await import('./trigger-registry.js');
        const memo = triggerDeclDefaults().memo;
        if (memo?.enabled && (state.status === 'done' || state.status === 'failed')) resultFp = resultFingerprint(state, memo.ignoreFields);
      } catch (error) { warnMemo(error); }
      return { status: state.status, ...(state.status === 'done' ? {} : { error: state.reason ?? `ended at ${state.path.at(-1) ?? '?'}` }) };
    }))(launch.graphPath, input, runId, controller.signal);
  } catch (error) {
    result = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
  }
  finishLaunch(db, runId, result.status === 'done' ? 'done' : 'failed', now().toISOString(), result.error ?? null, resultFp);
  return result;
}

// ── lag rows (watchers) ──────────────────────────────────────────────────────────────────────────────────────────────
export interface TriggerLagRow {
  graphId: string;
  /** Seconds the open run has been running (null = nothing in flight). */
  inFlightSec: number | null;
  timeoutSec: number;
  /** Seconds between the last window and the launch of its first attempt — how late the tick started it (a retry's backoff is not lag). */
  launchDelaySec: number | null;
  lastStatus: LaunchStatus | null;
  late: boolean;
}

/** Pure over the ledger: one row per trigger that ever launched — in flight age vs its timeout, last launch delay. */
export function triggerLagRows(db: Database, now: Date, policy: RunTimeoutPolicy): TriggerLagRow[] {
  ensureLaunchTable(db);
  const latest = db.query(`SELECT l.* FROM graph_trigger_launches l JOIN (SELECT graph_id, MAX(started_at) AS m FROM graph_trigger_launches GROUP BY graph_id) x
    ON l.graph_id = x.graph_id AND l.started_at = x.m ORDER BY l.graph_id`).all() as Record<string, unknown>[];
  const seen = new Set<string>();
  const rows: TriggerLagRow[] = [];
  for (const raw of latest) {
    const l = launchFrom(raw);
    if (seen.has(l.graphId)) continue;
    seen.add(l.graphId);
    const startedMs = Date.parse(l.startedAt);
    const inFlightSec = l.status === 'running' && Number.isFinite(startedMs) ? Math.max(0, Math.round((now.getTime() - startedMs) / 1000)) : null;
    const delay = l.attempt === 1 && Number.isFinite(startedMs) && Number.isFinite(Date.parse(l.window)) ? Math.max(0, Math.round((startedMs - Date.parse(l.window)) / 1000)) : null;
    // The cap this run was launched with (it already folds in the graph's goal deadline); the policy is only a fallback for odd rows.
    const timeoutSec = l.timeoutSec > 0 ? l.timeoutSec : runTimeoutSec(policy, l.graphId);
    rows.push({ graphId: l.graphId, inFlightSec, timeoutSec, launchDelaySec: delay, lastStatus: l.status,
      late: (inFlightSec !== null && inFlightSec > timeoutSec) || (delay !== null && delay > policy.lagWarnSec) });
  }
  return rows;
}

const mmss = (sec: number): string => (sec >= 60 ? `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s` : `${sec}s`);
/** One short text per trigger for the watchers roll-up. */
export function lagText(r: TriggerLagRow): string {
  const flight = r.inFlightSec !== null ? `실행 ${mmss(r.inFlightSec)}/${mmss(r.timeoutSec)}` : `마지막 ${r.lastStatus ?? '?'}`;
  return `${r.graphId} ${flight} · 발사 지연 ${r.launchDelaySec === null ? '?' : mmss(r.launchDelaySec)}`;
}
