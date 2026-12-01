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
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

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
    input_json TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_graph ON graph_trigger_launches (graph_id, status)');
  // One OPEN launch per (trigger, window, attempt): a racing tick inserts nothing; a manual re-arm after the run ended may launch again.
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS graph_trigger_launches_open_key ON graph_trigger_launches (launch_key) WHERE status = 'running'");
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
  return db.query(`INSERT OR IGNORE INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, input_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`).run(row.runId, row.graphId, row.window, row.attempt, row.launchKey, row.graphPath, row.startedAt,
    Math.round(row.timeoutSec), row.inputJson).changes === 1;
}

export function recordLaunchPid(db: Database, runId: string, pid: number, pidStartedAt: string): void {
  db.query('UPDATE graph_trigger_launches SET pid = ?, pid_started_at = ? WHERE run_id = ?').run(pid, pidStartedAt, runId);
}

/** Close a launch once (only a `running` row moves): the child's own report, the collector's lost/killed verdict. */
export function finishLaunch(db: Database, runId: string, status: Exclude<LaunchStatus, 'running'>, at: string, error?: string | null): boolean {
  ensureLaunchTable(db);
  return db.query(`UPDATE graph_trigger_launches SET status = ?, ended_at = ?, error = ? WHERE run_id = ? AND status = 'running'`)
    .run(status, at, error ? error.slice(0, 500) : null, runId).changes === 1;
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

// ── timeout policy ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface RunTimeoutPolicy { defaultSec: number; perGraph: Readonly<Record<string, number>>; lagWarnSec: number; deferSec: number }

/** Pure: the trigger-registry pack text → its `run_timeout:` block. Throws on a missing / non-positive value. */
export function parseRunTimeoutPolicy(text: string): RunTimeoutPolicy {
  const y = (parseYaml(text) ?? {}) as { version?: unknown; run_timeout?: Record<string, unknown> };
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
  return { defaultSec: pos(block.default_sec, 'default_sec'), perGraph: per, lagWarnSec: pos(block.lag_warn_sec, 'lag_warn_sec'),
    deferSec: pos(block.defer_sec, 'defer_sec') };
}

export function loadRunTimeoutPolicy(path = resolve(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml')): RunTimeoutPolicy {
  return parseRunTimeoutPolicy(readFileSync(path, 'utf8'));
}

export const runTimeoutSec = (policy: RunTimeoutPolicy, graphId: string): number => policy.perGraph[graphId] ?? policy.defaultSec;

// ── pinned install root ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Resolve the package root ONCE per tick to the real directory behind it (an install's `current` symlink → versions/<sha>).
 * Null = the root does not resolve right now (a rail swap between unlink and link) — the caller defers launches, never throws.
 */
export function pinRoot(root: string, real: (p: string) => string = realpathSync): string | null {
  try { return real(root); } catch { return null; }
}

/** The graph file a launch runs: absolute declarations stay as they are, relative ones resolve under the pinned root. */
export function pinnedGraphPath(pinned: string, file: string): string { return isAbsolute(file) ? file : join(pinned, file); }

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

/** Stop exactly the recorded runner (its process group) after re-checking its start time — a reused PID is never touched. */
export function stopLaunch(pid: number, pidStartedAt: string, startMs: (pid: number) => number | null, toleranceMs: number,
  kill: (pid: number, signal: NodeJS.Signals) => void = (p, s) => process.kill(p, s)): string {
  if (!launchAlive(pid, pidStartedAt, startMs, toleranceMs)) return `pid ${pid} already gone`;
  try { kill(-pid, 'SIGTERM'); return `SIGTERM process group ${pid}`; }
  catch {
    try { kill(pid, 'SIGTERM'); return `SIGTERM pid ${pid}`; }
    catch (error) { return `stop pid ${pid} failed: ${error instanceof Error ? error.message : String(error)}`; }
  }
}

// ── child body ───────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * `eln loop trigger run-launch <runId>`: read the launch row, run the graph in this process, report done/failed on the row.
 * The tick that launched it is long gone; the next tick reads the row (collect).
 */
export async function runLaunchChild(db: Database, runId: string, stateRoot: string,
  run?: (graphPath: string, input: unknown, runId: string) => Promise<{ status: string; error?: string }>): Promise<{ status: string; error?: string }> {
  const launch = readLaunch(db, runId);
  if (!launch) throw new Error(`no launch row for run ${runId}`);
  if (launch.status !== 'running') return { status: launch.status, ...(launch.error ? { error: launch.error } : {}) };
  let result: { status: string; error?: string };
  try {
    if (!existsSync(launch.graphPath)) throw new Error(`graph file missing: ${launch.graphPath}`);
    const input = JSON.parse(launch.inputJson) as unknown;
    result = await (run ?? (async (graphPath, inp, id) => {
      const { runGraph } = await import('../graph-runner/runner.js');
      const state = await runGraph(graphPath, { input: inp as Record<string, unknown>, runId: id, quiet: true, deps: { root: stateRoot } });
      return { status: state.status, ...(state.status === 'done' ? {} : { error: state.reason ?? `ended at ${state.path.at(-1) ?? '?'}` }) };
    }))(launch.graphPath, input, runId);
  } catch (error) { result = { status: 'failed', error: error instanceof Error ? error.message : String(error) }; }
  finishLaunch(db, runId, result.status === 'done' ? 'done' : 'failed', new Date().toISOString(), result.error ?? null);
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
    const timeoutSec = runTimeoutSec(policy, l.graphId);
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
