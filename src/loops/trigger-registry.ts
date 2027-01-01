/**
 * Graph trigger registry — the single SSOT for «which graph fires when, for whom, and what counts as done».
 *
 * SCHEDULER-TO-GRAPH-RUNNER Phase 1 (대표 11-25 P0). A loop graph declares its trigger in its `loop:` header
 * (cron · owner · goal predicate · failure policy · legacy path). `registerTrigger` copies that declaration
 * into one registry row (graph_trigger_registry in the same graph-trigger-registry.db that already holds the
 * per-run dispatch bindings), and one crontab entry — `eln loop trigger tick` — drives every registered graph.
 *
 * Per tick, per trigger:
 *   1. due window = latest cron fire ≤ now (older missed windows are recorded `stale-skipped`, never replayed).
 *   2. claim (graph_id, window) with INSERT OR IGNORE → a double trigger / concurrent tick dedupes to one run.
 *   3. run the graph (runId bound through registerGraphTriggerRun so the run identity is the existing SSOT).
 *   4. goal predicate (checkable from a file or ledger) decides done; a failed run or a missed goal deadline
 *      retries with backoff, and exhausting retries posts an exception card to the owner — never silent.
 *   5. shadow → live: in `shadow` the graph writes only a shadow receipt (no side effect) while the legacy path
 *      keeps running; after N goal-verified shadow windows the legacy entry is disabled (schedule CRUD or a
 *      cutover marker) and only then the trigger turns `live` — legacy first, so there is no gap and no double.
 *      N defaults to 0 (대표 11-29 14:0x «그림자 모드 웬만해서는 만들지 마세요»): a new trigger with a legacy path
 *      cuts over on its first tick, before the window fires, so its first run is already live. The proof is the
 *      sim world and edge scenes before landing; correction happens live. `cutover_after: N` stays for the few
 *      declarations that must earn N windows first.
 */
import { triggerRegistryPath, rowFrom, listTriggers, fireFrom, listFires } from './trigger-ledger-read.js';
export { triggerRegistryPath, listTriggers, listFires } from './trigger-ledger-read.js';
import { Database } from 'bun:sqlite';
import { repoRoot, withOpsValues } from '../kit/ops-values/reader.js';
import { parse as parseYaml } from 'yaml';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { currentTriggerRoot, pathWithin, recoverTriggerFile, stableTriggerFile } from './trigger-install-paths.js';
import { debug } from '../debug/log.js';
import { nextLoopWindow, previousLoopFire, triggerTickSchedule } from './schedule-due.js';
import { registerGraphTriggerDispatchBinding } from './graph-trigger-dispatch-lease.js';
import { evaluatePredicate, type ConditionProbes, type Predicate } from './trigger-conditions.js';
import { lateIncident, medianRunMin, readLateness } from './trigger-lateness.js';
import { graphDigest, keepLetter, readTriggerLatestWindow, letterForCause, type parseMemoPolicy, readMemoStreak, warnMemo, ensureTriggerHealth, loadTriggerHealthPolicy, notifyTriggerHealth, readTriggerExceptionStreak, repairsLastHour, syncTriggerHealth, TRIGGER_HEALTH_DOMAIN } from './trigger-memo.js';
import { clipWhy, NO_REASON } from '../graph-runner/failure-reason.js';
import type { OutcomeProbe } from './outcome-alarms.js';
import { worldSweepProofAt } from '../resource-ledger/world-sweep-proof.js';
import { isNowInQuietWindow, isQuietWindowExempt, type ReleaseWindowQuietPolicy } from './release-window-quiet.js';
import { applyRegistryPragmas } from './trigger-tick-guard.js';
import { readHeldTick } from '../kit/tick-lock/locked-tick.js';
import { endWait, noteWait, readIsolation, readWaits, recordChild, recordInProcessDurations, recordIsolatedRun, setTurn, turnHolder, waitTold, type RowIsolatePolicy, type IsolationRow } from './trigger-row-isolate.js';
import { thinkBudget, type tickLoadPolicy } from './tick-load.js';
import { admitLaneLaunch, capDeferredSinceLastStart, oldestCapDeferredWindows, ordinaryAged, recentForcedStarts, recordForcedStart, dropForcedStart, classifyReserve, recentLaunchStarts, recentPriorityStarts, recentReservedStarts, startRateGate, type StartRateGate, type LaunchWay, groupBudgetOf, ensureGroupStartTable, recentGroupStarts, recordGroupStart, dropGroupStart, triggerGroupOf, type StartRatePolicy, claimLaunch, ensureLaunchTable, finishLaunch, launchKeyOf, openLaunches, pinnedGraphPath, readLaunch, recordLaunchPid, runTimeoutSec,
  type LaunchedProcess, type LaunchRow, type RunTimeoutPolicy, type SlotHolder, type TriggerLane } from './trigger-launch.js';

import { sha, triggerDeclSha, type ConditionDecl, type TriggerDecl } from './trigger-declaration.js';
import { triggerDeclDefaults } from './trigger-declaration-policy.js';

export { readTriggerDecl, shippedTriggerFiles, triggerDeclSha, triggerSourceIdentity,
  type ConditionDecl, type GoalDecl, type LegacyDecl, type TriggerDecl } from './trigger-declaration.js';
export { parseTriggerRegistryPolicy, triggerDeclDefaults, triggerRegistryPolicyPath,
  type TriggerDeclDefaults } from './trigger-declaration-policy.js';

export type TriggerStage = 'shadow' | 'live' | 'retired';
export type FireStatus = 'running' | 'dispatched' | 'retry-wait' | 'done' | 'exception' | 'stale-skipped' | 'memo-skipped';

/** HQ lease answer for one tick: may this host run the HQ share (`scope: hq`) of the registry? */
export interface HqTickGate { run: boolean; reason: string; holder?: string; generation?: number }

import { cardTarget, incident, recordChange, validateGroup, validateOwner, type Reason } from './trigger-accountability.js';
import { loadRunTimeoutPolicy, sizeGroupOf, type GroupBudget } from './trigger-launch.js';
import { graphRunPath } from '../graph-runner/runner/state-store.js';
import { coveredRetriesStepAside } from './trigger-retry-aside.js';
import { appendTriggerEvent, triggerEventLedgerPath } from './trigger-events.js';
import { readHqRelief } from '../kit/host-load-relief/hq.js';
import { readMeasuredCpuHolds, verifyMeasuredCpuHold } from '../kit/host-load-relief/measured-order.js';
import { landingPolicy, noInstallUntil } from './rail-landing-policy.js';

let loadWaitGraph: string | undefined;
/** Is this the install trigger, inside the window where none may start? A value or a policy that cannot be read holds no install. */
function noInstallNow(graphId: string, stateRoot: string | undefined, now: Date, events: TickEvent[]): boolean {
  try {
    if (graphId !== (loadWaitGraph ??= landingPolicy().load_wait_graph)) return false;
    const until = noInstallUntil(stateRoot, +now);
    if (until) events.push({ graphId, event: 'load-held', detail: `no install starts before ${new Date(until).toISOString()} (rail-on-landing.yaml#no_start)` });
    return !!until;
  } catch (error) {
    debug.log('loops.trigger-registry', 'no-start-unread', { graphId, why: String(error).slice(0, 300) }, { level: 'warn' });
    return false;
  }
}

export interface TriggerRow extends TriggerDecl {
  declaredOwner?: string;
  declaredGroup?: string | null;
  lastReason?: Reason | null;
  stage: TriggerStage;
  shadowSuccesses: number;
  declSha: string;
  registeredAt: string;
  lastWindow: string | null;
  lastStatus: FireStatus | null;
  lastRunId: string | null;
  lastAt: string | null;
}

type FireCause = 'predicate' | 'max-wait' | 'cron';

export interface FireRow {
  cause?: FireCause;
  graphId: string;
  window: string;
  stage: TriggerStage;
  status: FireStatus;
  attempt: number;
  runId: string | null;
  dispatchedAt: string | null;
  checkAt: string | null;
  nextRetryAt: string | null;
  error: string | null;
  card: string | null;
  reason?: string;
}

export interface TickRunResult { status: string; runId: string; error?: string }

/**
 * TRIGGER-TICK-NONBLOCKING: with a launcher the tick starts each run as a detached process and returns; the next tick collects
 * the run's outcome from the launch ledger (src/loops/trigger-launch.ts). Without one (unit sims) `runGraph` is awaited as before.
 */
export interface TriggerLauncher {
  /** The package root pinned for this tick (realpath of the install · null = unresolvable now → every launch defers). */
  root: string | null;
  /** The graph file one trigger runs from. Absent = the shipped path under `root`. */
  graphPath?(file: string): string;
  timeouts: RunTimeoutPolicy;
  /** Start the detached runner of one claimed launch row; never waits for the run. */
  start(launch: LaunchRow): Promise<LaunchedProcess>;
  /** Is the recorded runner still that process (pid ⊕ start time)? */
  alive(pid: number, pidStartedAt: string): boolean;
  /** Stop exactly that runner (its process group + any detached active cmd-node group); returns what was done. */
  stop(pid: number, pidStartedAt: string, context?: { readonly graphId: string; readonly runId: string; readonly timedOut?: boolean }): string;
  /** Reap any surviving detached cmd-node group when the runner process already disappeared without reporting. */
  stopActiveNode?(graphId: string, runId: string): string | null;
  /** Fallback when the runner is gone without reporting: the graph run ledger's final status (null = none). */
  ledgerStatus?(graphId: string, runId: string): string | null;
  /** TRIGGER-LAUNCH-CAP: this host's load now (load1 null = unknown → no shed). Absent = no shed. */
  load?(): { load1: number | null; ncpu: number };
}

export interface TriggerTickDeps {
  /** Offline measurement seam; production re-reads the current install and main history. */
  railInstallLag?: (nowMs: number) => number | null;
  /** Ordinary think floor (effective limit on the pass-local copy) across detached runners and isolated --only passes. */
  tickLimit?: number;
  deferForcedStarts?: boolean;
  watchFacts?: (now: Date, registeredAt: string) => void;
  saturation?: ReturnType<typeof tickLoadPolicy>['saturation'] & { subject: string };
  tickThink?: { ceiling: number; report: (row: object) => void };
  council?: ReturnType<typeof tickLoadPolicy>['council'];
  tickStages?: ReadonlyMap<string, { name: string; max: number; dedicated?: boolean; first?: string; ownCpuGroup?: boolean }>;
  /** SHORT-RUNS-OWN-LANE: loops whose runs are short wait in a lane of their own · absent = one queue for all */
  tickShort?: ReturnType<typeof tickLoadPolicy>['short'];
  now: () => Date;
  railLoad5?: () => number;
  /** Run one graph for a window; the engine never spawns on its own so sims inject a virtual runner. */
  runGraph: (decl: TriggerDecl, input: TriggerRunInput, runId: string) => Promise<TickRunResult>;
  /** Exception card to the owner; must return an identifier (mail id) — the engine records it. */
  postCard: (owner: string, body: string) => Promise<string>;
  /** The trigger works again: mark the letters about it (the identifiers postCard gave) as done · absent = they stay open. */
  answerCards?: (cards: readonly string[]) => readonly string[];
  /** Hand one overdue health episode to repair (the failure inbox) · absent = mail only. */
  fileFailure?: (episode: { readonly graphId: string; readonly owner: string; readonly firstAt: string; readonly cause: string }) => void;
  /** Disable / enable a legacy schedule through the schedule CRUD. */
  scheduleAction: (action: 'disable' | 'enable', id: string) => Promise<void>;
  /** Template variables for goal and marker paths. */
  vars: { seatState: string; stateRoot: string };
  /** Condition predicate probes (required only when a condition trigger is registered). */
  probes?: ConditionProbes;
  /** Parsed memo policy override for an isolated tick. */
  memoPolicy?: ReturnType<typeof parseMemoPolicy>;
  /** Global `loops.trigger.cutoverAfter` override; 0 = cut over on the first tick after register (no shadow run). */
  cutoverAfterOverride?: number | (() => number | undefined);
  /** OUTCOME-DONE-ALARMS: outcome probe per graph id, read every tick (src/loops/outcome-alarms.ts). */
  outcomes?: Readonly<Record<string, OutcomeProbe>>;
  /** Who else hears an outcome alarm besides the graph owner (default OP). */
  outcomeCc?: string;
  /**
   * HOST-SCHEDULE-INTERNAL: the HQ fence, asked ONCE per tick (only when an hq-scoped trigger is due for a look). `run: false`
   * → every hq-scoped trigger is left untouched this tick (no fire · no goal check · no retry · no outcome probe) and one
   * `hq-fenced` event says why; host-scoped triggers run as usual. Absent = single-host install: everything runs. A gate
   * that throws fails closed for the hq share (same as `hq fence` refusing a crontab line).
   */
  hqGate?: () => HqTickGate | Promise<HqTickGate>;
  /** Seam for sims: read one run's liveness. Default = the graph run ledger under `vars.stateRoot` ⊕ PID start-time check. */
  runLiveness?: (graphId: string, runId: string) => Promise<RunLiveness>;
  /** RELEASE-WINDOW-QUIET: when provided, suppresses non-exempt cron firings inside the quiet window (03:00–06:30 KST). */
  quietWindowPolicy?: ReleaseWindowQuietPolicy | null;
  /** Seam for fault-path tests: read open fire rows for one graph. Default = SQLite SELECT on `graph_trigger_fires`. */
  readOpenFires?: (graphId: string, statuses: readonly FireStatus[]) => Record<string, unknown>[];
  /** Seam for fault-path tests: guarded fire row update. Default = SQLite UPDATE on `graph_trigger_fires`. */
  writeFire?: (graphId: string, window: string, fields: FireUpdateFields, at: string, guard?: { status: FireStatus; attempt: number }) => boolean;
  /** TRIGGER-TICK-NONBLOCKING: detached launches (the CLI tick's default). Absent = `runGraph` is awaited in the tick. */
  launcher?: TriggerLauncher;
  /** TRIGGER-LAUNCH-CAP: this tick's start-rate gate (set by tickTriggers from timeouts.startRate · absent = unbounded). */
  launchBudget?: StartRateGate;
  /** Clock boundary for launch spacing. The deadline belongs to this pass only. */
  sleep?: (ms: number) => Promise<void>;
  pacing?: { gapMs: number; until: number; leaseMs: number; sleptMs: number };
  /** SHED-KEEPS-ITS-ORDER: the graphs the start gate held back in this pass, with the reason. */
  launchHeld?: Map<string, string>;
  /** EVERY-DUE-LOOP-GETS-A-TURN: every row this pass put off, with the reason. */
  putOff?: Map<string, string>;
  launchGroups?: LaunchGroups;
  /** TRIGGER-ROW-ISOLATE: per-trigger process boundary for rows that keep holding the tick. Absent = every row in-process. */
  isolate?: RowIsolateDeps;
}

export interface RowIsolateDeps {
  /** Simulated child identity. Live --only passes use the PID registered by the CLI. */
  selfPid?: number;
  policy: RowIsolatePolicy;
  /** Start a detached `eln loop trigger tick --only <graphId>` (its own process group). */
  launch(graphId: string): Promise<{ pid: number; pidStartedAt: string }>;
  /** The recorded child is still that process (pid ⊕ start time). */
  alive(pid: number, pidStartedAt: string): boolean;
  /** Stop that exact child (process group) — returns a line for the event. */
  stop(pid: number, pidStartedAt: string): string;
}

export type FireUpdateFields = Partial<Record<'status' | 'attempt' | 'run_id' | 'dispatched_at' | 'check_at' | 'next_retry_at' | 'error' | 'card', string | number | null>>;

/** One graph run as the single-flight guard sees it: alive only with a `running` ledger row AND its runner PID verified alive. */
export interface RunLiveness { alive: boolean; startedAt: string | null; why: string; /** Hold cap override (a launched run is held until its own timeout stops it). */ capMs?: number }

export interface TriggerRunInput {
  graphId: string;
  window: string;
  stage: TriggerStage;
  attempt: number;
  shadowDir: string;
  vars: TriggerTickDeps['vars'];
  /** Why this run fired: `cron`, `condition: <evidence>`, `max-wait: <evidence>`. */
  reason?: string;
}

export interface TickEvent {
  cause?: FireCause;
  graphId: string;
  window?: string;
  event: 'fired' | 'deduped' | 'refused' | 'stale-skipped' | 'memo-skipped' | 'done' | 'retry-scheduled' | 'exception' | 'cutover' | 'cutover-failed' | 'goal-pending'
    | 'expired' | 'cooldown-held' | 'load-held' | 'load-wait-failed' | 'urgent-lost' | 'answered-dropped' | 'max-wait-card' | 'condition-error' | 'outcome-alarm' | 'unknown-alarm'
    | 'skipped-in-flight' | 'stale-in-flight' | 'hq-fenced' | 'quiet-window-skipped' | 'retry-read-error' | 'retry-write-error'
    | 'launched' | 'deferred' | 'run-timeout' | 'run-lost' | 'shed' | 'supervisor-starved' | 'launch-cap'
    | 'row-slow' | 'row-isolated' | 'row-released' | 'row-isolate-launched' | 'row-isolate-timeout' | 'row-isolate-error'
    | 'think-saturated' | 'council-incident' | 'starved-force-start';
  detail?: string;
}

/** Extra minutes past the goal deadline before a silent `running` claim is treated as a dead tick. */
const RUNNING_GRACE_MIN = 10;

const PACKAGE_ROOT = resolve(import.meta.dir, '../..');

export function openTriggerRegistry(stateRoot: string, packageRoot = PACKAGE_ROOT): Database {
  // The loop log refuses a folder that others may write to; a server with umask 002 would make one here.
  mkdirSync(stateRoot, { recursive: true, mode: 0o755 });
  const db = new Database(triggerRegistryPath(stateRoot));
  applyRegistryPragmas(db); // TRIGGER-TICK-LOCK-SPIRAL: WAL ⊕ busy_timeout from trigger-registry.yaml tick_guard
  db.exec(`CREATE TABLE IF NOT EXISTS trigger_changes(
    seq INTEGER PRIMARY KEY, graph_id TEXT, field TEXT, value TEXT, actor TEXT, why TEXT, at TEXT);
    CREATE INDEX IF NOT EXISTS trigger_changes_id ON trigger_changes(graph_id,seq);
    CREATE TABLE IF NOT EXISTS trigger_incidents(id TEXT PRIMARY KEY)`);
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_registry (
    graph_id TEXT PRIMARY KEY,
    decl_json TEXT NOT NULL,
    decl_sha TEXT NOT NULL,
    stage TEXT NOT NULL,
    shadow_successes INTEGER NOT NULL DEFAULT 0,
    registered_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_fires (
    graph_id TEXT NOT NULL,
    window TEXT NOT NULL,
    stage TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    run_id TEXT,
    dispatched_at TEXT,
    check_at TEXT,
    next_retry_at TEXT,
    error TEXT,
    card TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (graph_id, window)
  )`);
  try { db.exec('ALTER TABLE graph_trigger_fires ADD COLUMN reason TEXT'); } catch { /* already there */ }
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'memo_skipped_at'").get()) {
    db.transaction(() => {
      if (db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'memo_skipped_at'").get()) return;
      db.exec('ALTER TABLE graph_trigger_fires ADD COLUMN memo_skipped_at TEXT');
      db.exec("UPDATE graph_trigger_fires SET memo_skipped_at = updated_at WHERE status = 'memo-skipped'");
    }).immediate();
  }
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'cause'").get()) {
    db.transaction(() => {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'cause'").get()) {
        db.exec('ALTER TABLE graph_trigger_fires ADD COLUMN cause TEXT');
      }
    }).immediate();
  }
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'event_input'").get()) {
    db.transaction(() => {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'event_input'").get())
        db.exec('ALTER TABLE graph_trigger_fires ADD COLUMN event_input TEXT');
    }).immediate();
  }
  // TRIGGER-TICK-LOCK-SPIRAL: window range reads (KPI · loop views · retention) never scan the whole fire history.
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_fires_window ON graph_trigger_fires (window)');
  // TRIGGER-TICK-BY-INDEX: a tick asks each trigger five times for its open fires. By (graph_id, window) alone every one of them read the whole
  // history (12-24, HQ: 188,000 fires, 198 triggers, 0.3 s for each of the five; 5 ms with this).
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_fires_status ON graph_trigger_fires (graph_id, status, window)');
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_fires_memo_skipped_at ON graph_trigger_fires (memo_skipped_at) WHERE memo_skipped_at IS NOT NULL');
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_conditions (
    graph_id TEXT PRIMARY KEY,
    fired_key TEXT,
    last_fire_at TEXT,
    max_wait_done TEXT,
    last_eval_at TEXT,
    last_met INTEGER,
    last_evidence TEXT
  )`);
  // TRIGGER-PRED-ABSENCE-MISMATCH: the predicate's evaluation memory (a `mismatch` streak) — JSON, one row per trigger.
  try { db.exec('ALTER TABLE graph_trigger_conditions ADD COLUMN pred_memo TEXT'); } catch { /* already there */ }
  try { db.exec('ALTER TABLE graph_trigger_conditions ADD COLUMN fire_window TEXT'); } catch { /* already there */ }
  // OUTCOME-DONE-ALARMS: the latest outcome reading per graph ⊕ the episode it is in ⊕ the last alarm (dedupe).
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_outcomes (
    graph_id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    summary TEXT NOT NULL,
    bad INTEGER NOT NULL,
    bad_since TEXT,
    alarm_key TEXT,
    alarm_card TEXT,
    alarm_at TEXT
  )`);
  ensureTriggerHealth(db);
  ensureLaunchTable(db); // TRIGGER-TICK-NONBLOCKING: the launch ledger lives beside the fires
  try {
    migrateTriggerFiles(db, packageRoot, stateRoot);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function isPluginTriggerFile(file: string, stateRoot: string): boolean {
  return pathWithin(resolve(stateRoot, 'plugins'), resolve(file));
}

function migrateTriggerFiles(db: Database, root: string, stateRoot: string): void {
  const rows = db.query<{ decl_json: string }, []>('SELECT decl_json FROM graph_trigger_registry').all();
  const updates = rows.flatMap(({ decl_json }) => {
    const decl = JSON.parse(decl_json) as TriggerDecl;
    if (isPluginTriggerFile(decl.file, stateRoot)) return [];
    const file = recoverTriggerFile(decl.file, root, decl.graphId);
    return file === decl.file ? [] : [{ previous: decl_json, decl, file }];
  });
  if (!updates.length) return;
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_path_migrations (
      graph_id TEXT NOT NULL, old_path TEXT NOT NULL, new_path TEXT NOT NULL, migrated_at TEXT NOT NULL
    )`);
    const at = new Date().toISOString();
    for (const { previous, decl, file } of updates) {
      const next = { ...decl, file };
      const changed = db.query('UPDATE graph_trigger_registry SET decl_json = ?, decl_sha = ? WHERE graph_id = ? AND decl_json = ?')
        .run(JSON.stringify(next), triggerDeclSha(next), decl.graphId, previous).changes;
      if (changed) db.query('INSERT INTO graph_trigger_path_migrations VALUES (?, ?, ?, ?)').run(decl.graphId, decl.file, file, at);
    }
  }).immediate();
}

export interface OutcomeRow { graphId: string; at: string; summary: string; bad: boolean; badSince: string | null; alarmKey: string | null; alarmCard: string | null; alarmAt: string | null }

export function listOutcomes(db: Database): Map<string, OutcomeRow> {
  const out = new Map<string, OutcomeRow>();
  for (const r of db.query('SELECT * FROM graph_trigger_outcomes').all() as Record<string, unknown>[])
    out.set(String(r.graph_id), { graphId: String(r.graph_id), at: String(r.at), summary: String(r.summary), bad: Number(r.bad) === 1,
      badSince: (r.bad_since as string | null) ?? null, alarmKey: (r.alarm_key as string | null) ?? null, alarmCard: (r.alarm_card as string | null) ?? null, alarmAt: (r.alarm_at as string | null) ?? null });
  return out;
}

/**
 * OUTCOME-DONE-ALARMS: read the graph's outcome probe, keep the bad episode's start, and — bad for the probe's hold —
 * post ONE card to the owner and the cc (OP) per episode key. A recovered reading closes the episode (the key resets).
 */
async function outcomeStep(db: Database, row: TriggerRow, probe: OutcomeProbe, deps: TriggerTickDeps, events: TickEvent[]): Promise<void> {
  const now = deps.now(); const at = now.toISOString();
  let reading: ReturnType<OutcomeProbe>;
  try { reading = probe(now); } catch (error) { debug.log('loops.trigger-registry', 'outcome-probe-error', { graphId: row.graphId, error: String(error).slice(0, 200) }); return; }
  if (!reading) return;
  const prev = listOutcomes(db).get(row.graphId);
  const badSince = reading.bad ? (prev?.bad && prev.badSince ? prev.badSince : at) : null;
  db.query(`INSERT INTO graph_trigger_outcomes (graph_id, at, summary, bad, bad_since, alarm_key, alarm_card, alarm_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(graph_id) DO UPDATE SET at = excluded.at, summary = excluded.summary, bad = excluded.bad, bad_since = excluded.bad_since`)
    .run(row.graphId, at, reading.summary, reading.bad ? 1 : 0, badSince, prev?.alarmKey ?? null, prev?.alarmCard ?? null, prev?.alarmAt ?? null);
  if (!reading.bad || !badSince) return;
  if (now.getTime() - Date.parse(badSince) < reading.holdMin * 60_000) return;
  const key = reading.key ?? `episode:${badSince}`;
  if (prev?.alarmKey === key) return;
  // Claim the key first (guarded) so two concurrent ticks post one card.
  const claimed = db.query(`UPDATE graph_trigger_outcomes SET alarm_key = ?, alarm_at = ? WHERE graph_id = ? AND alarm_key IS ?`).run(key, at, row.graphId, prev?.alarmKey ?? null).changes === 1;
  if (!claimed) return;
  const body = `[graph-outcome alarm] ${row.graphId}: the loop reports done but its outcome is ${reading.summary} — ${reading.detail}${row.supervisor ? ` · owner supervisor loop:${row.supervisor}` : ''}`;
  // OP-SENDERS-REROUTE (12-09): no tab reads OP's box any more — the copy (and an OP-owned trigger's card) goes to the OP organ's
  // captain intake (COS · one card, never a duplicate)
  const cc = (deps.outcomeCc ?? 'COS').toUpperCase();
  const owner = row.owner.toUpperCase();
  const to = [...new Set([owner === 'OP' ? cc : owner, cc].map(seat => cardTarget(row, seat)))];
  const cards: string[] = [];
  for (const seat of to) cards.push(`${seat}:${await safeCard(deps, seat, body)}`);
  db.query('UPDATE graph_trigger_outcomes SET alarm_card = ? WHERE graph_id = ?').run(cards.join(' '), row.graphId);
  events.push({ graphId: row.graphId, event: 'outcome-alarm', detail: `${reading.summary} → ${cards.join(' ')}` });
  debug.log('loops.trigger-registry', 'outcome-alarm', { graphId: row.graphId, key, summary: reading.summary, cards });
}

/** `hq` unless the declaration says `host` (HOST-SCHEDULE-INTERNAL). */
export const triggerScope = (decl: Pick<TriggerDecl, 'scope'>): 'hq' | 'host' => decl.scope === 'host' ? 'host' : 'hq';

/**
 * HOST-SCHEDULE-INTERNAL event door: the graph ids whose condition reads `ledger` through an `event` atom whose `match`
 * accepts `row` — the triggers an emitted event should be ticked for at once (instead of waiting for the next beat).
 */
export function triggersForEvent(rows: readonly TriggerRow[], ledger: string, row: Record<string, unknown>, expand: (s: string) => string): string[] {
  const hit = (p: Predicate) => someEvent(p, event => expand(event.ledger) === ledger && Object.entries(event.match).every(([k, v]) => row[k] === v));
  return rows.filter(r => r.stage !== 'retired' && r.condition && hit(r.condition.predicate)).map(r => r.graphId);
}

function someEvent(p: Predicate, hit: (p: Extract<Predicate, { kind: 'event' }>) => boolean): boolean {
  switch (p.kind) {
    case 'all': case 'any': return p.of.some(child => someEvent(child, hit));
    case 'not': return someEvent(p.of, hit);
    case 'event': return hit(p);
    default: return false;
  }
}

/**
 * KPI-OWNERS register door: why this declaration may not be registered (null = it may). A detector without an owner
 * supervisor, or one naming an agent this install does not have, is «보기만 하는 감지기» — refused, never registered silently.
 * `agentsDir` = the graphs/loop-agents tree beside the declaration (repo · install · plugin package).
 */
export function detectorOwnerRefusal(decl: Pick<TriggerDecl, 'graphId' | 'supervisor'>, agentsDir: string): string | null {
  if (!decl.supervisor) return `trigger ${decl.graphId}: no owner supervisor — declare supervisors: [{ ref: 'loop:<agent>@1', role: primary }] (KPI-OWNERS · D18: a detector nobody owns is refused)`;
  if (!existsSync(join(agentsDir, decl.supervisor, 'agent.yaml'))) return `trigger ${decl.graphId}: owner supervisor ${decl.supervisor} has no ${join(agentsDir, decl.supervisor, 'agent.yaml')} (KPI-OWNERS)`;
  return null;
}

let sizeGroups: GroupBudget | undefined;
const sizePolicy = (): GroupBudget | undefined => sizeGroups ??= loadRunTimeoutPolicy().startRate?.groups;
function cronGroups(rows: TriggerRow[]) {
  const groups = new Map<string, string[]>();
  for (const row of rows) if (row.cron && row.stage !== 'retired') {
    const key = sizeGroupOf(sizePolicy(), row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row.graphId);
  }
  return groups;
}

// Called under the writer lock. Existing members may update in place while an overload is repaired.
function admitCron(db: Database, row: TriggerRow, before?: TriggerRow) {
  if (!row.cron || row.stage === 'retired' || (before?.cron && before.stage !== 'retired' && before.group === row.group)) return;
  const cap = sizePolicy()?.sizeWarn;
  const mine = sizeGroupOf(sizePolicy(), row);
  const members: string[] = [];
  const rows = db.query<{ decl_json: string; override: string | null }, []>(`SELECT decl_json,
    (SELECT value FROM trigger_changes c WHERE c.graph_id=r.graph_id AND field='group' ORDER BY seq DESC LIMIT 1) AS override
    FROM graph_trigger_registry r WHERE stage!='retired' AND json_extract(decl_json,'$.cron') IS NOT NULL`).all();
  for (const entry of rows) {
    const decl = JSON.parse(entry.decl_json) as TriggerDecl;
    if (sizeGroupOf(sizePolicy(), { ...decl, group: entry.override ?? decl.group }) === mine) members.push(decl.graphId);
  }
  if (cap && members.length > cap) {
    const error = Error(`TriggerGroupFull: ${mine} exceeds ${cap}: ${members.join(', ')}`);
    error.name = 'TriggerGroupFull';
    throw error;
  }
}

export function changeTrigger(db: Database, id: string, field: 'owner' | 'group', value: string, by: string, why: string, now = new Date()) {
  return db.transaction(() => {
    const read = () => {
      const raw = db.query<Record<string, unknown>, [string]>('SELECT * FROM graph_trigger_registry WHERE graph_id=?').get(id);
      if (!raw) throw Error('Unknown trigger ' + id);
      return rowFrom(raw, db);
    };
    const before = read();
    if (field === 'owner') validateOwner(before, value);
    else validateGroup(before, value);
    recordChange(db, id, { field, value, by, why, at: now.toISOString() });
    const row = read();
    admitCron(db, row, before);
    return row;
  }).immediate();
}

/**
 * Single registration. The same declaration twice is a no-op (`created: false`); a different declaration for an
 * already registered graph is refused unless `update` is set — two writers cannot silently overwrite each other.
 * New triggers start in `shadow` when they declare a legacy path, otherwise `live`. With the default
 * `cutoverAfter` 0 the shadow row only lasts until the next tick, which disables the legacy path and then runs live.
 */
export function registerTrigger(db: Database, decl: TriggerDecl, options: { now?: Date; update?: boolean; packageRoot?: string; expectedLiveSha?: string; expectedOwner?: string; onRegistered?: (updated: boolean) => void } = {}): { created: boolean; updated: boolean; row: TriggerRow; retired: string[] } {
  decl = { ...decl, file: stableTriggerFile(decl.file, options.packageRoot ?? PACKAGE_ROOT) };
  const json = JSON.stringify(decl);
  const declSha = sha(json);
  const at = (options.now ?? new Date()).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(decl.graphId) as Record<string, unknown> | null;
    if (options.expectedLiveSha !== undefined && (existing?.decl_sha !== options.expectedLiveSha || existing?.stage !== 'live'))
      throw new Error('Trigger changed since drift observation; retain the existing owner handoff');
    const before = existing ? rowFrom(existing, db) : undefined;
    if (options.expectedOwner !== undefined && before?.owner !== options.expectedOwner)
      throw new Error('Trigger owner changed since drift observation; retain the existing owner handoff');
    let created = false; let updated = false;
    if (!existing) {
      db.query(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, shadow_successes, registered_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, ?)`).run(decl.graphId, json, declSha, decl.legacy ? 'shadow' : 'live', at, at);
      created = true;
    } else if (existing.decl_sha !== declSha) {
      const { loopAgent, ...previousShape } = decl;
      const identityBackfill = loopAgent !== undefined && existing.decl_sha === sha(JSON.stringify(previousShape));
      if (!options.update && !identityBackfill) throw new Error(`trigger ${decl.graphId} is already registered with a different declaration (sha ${String(existing.decl_sha)} ≠ ${declSha}); re-register with --update`);
      db.query('UPDATE graph_trigger_registry SET decl_json = ?, decl_sha = ?, updated_at = ? WHERE graph_id = ?').run(json, declSha, at, decl.graphId);
      updated = true;
    }
    // Absorbed triggers retire in the same transaction as the absorber's registration: one writer per job, never two.
    const retired: string[] = [];
    for (const id of decl.absorbs ?? [])
      if (db.query(`UPDATE graph_trigger_registry SET stage = 'retired', updated_at = ? WHERE graph_id = ? AND stage != 'retired'`).run(at, id).changes === 1) retired.push(id);
    const row = rowFrom(db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(decl.graphId) as Record<string, unknown>, db);
    if (created || updated) {
      if (decl.group) validateGroup(decl, decl.group);
      if (row.group?.includes('/')) validateGroup(row, row.group);
      if (row.owner !== decl.owner) validateOwner(row, row.owner);
      admitCron(db, row, before);
    }
    options.onRegistered?.(updated);
    db.exec('COMMIT');
    debug.log('loops.trigger-registry', 'register', { graphId: decl.graphId, created, updated, stage: row.stage, retired });
    return { created, updated, row, retired };
  } catch (error) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** The triggers that still run (stage ≠ `retired`) — the ONE reader every supervisor counts loops through (watchers-check ·
 *  run-doctor · guardian pulse · fed-analyst · OP world card): a retired (absorbed) trigger is history, never a live loop,
 *  so its last beat · last exception is nobody's incident (11-28 #40634 → run-doctor carded watchers-check 62 min after it
 *  was retired). The CLI list keeps `listTriggers` (it shows the retired rows on purpose). */
export function listLiveTriggers(db: Database): TriggerRow[] {
  return listTriggers(db).filter(r => r.stage !== 'retired');
}

/** Move one trigger between `live` and `retired` (LOOP-AGENTS-AS-PLUGINS P3: plugin remove retires · re-install revives).
 *  The row and its fires stay — history, never ticked while retired. Returns whether the stage changed. */
export function setTriggerStage(db: Database, graphId: string, stage: 'live' | 'retired', now = new Date()): boolean {
  return db.transaction(() => {
    const changed = db.query(`UPDATE graph_trigger_registry SET stage = ?, updated_at = ? WHERE graph_id = ? AND stage != ?`).run(stage, now.toISOString(), graphId, stage).changes === 1;
    if (changed) debug.log('loops.trigger-registry', 'stage', { graphId, stage });
    if (changed && stage === 'live') admitCron(db, listTriggers(db).find(r => r.graphId === graphId)!);
    return changed;
  }).immediate();
}

/** TRIGGER-REVIVE-DOOR (OP 12-09 18:5x · tc/ux/mk-super-agent stayed `retired` after their live body landed — the CLI had retire but no
 *  way back, `register --update` keeps the stage, and `federation up` revives only as part of a whole-space reconcile): the undo of
 *  `retire` for ONE trigger — retired → live, the row and its fires kept. Unknown id = error · already live/shadow = no change. */
export function reviveTrigger(db: Database, graphId: string, now: Date = new Date()): { graphId: string; was: TriggerStage; stage: TriggerStage; changed: boolean } {
  const raw = db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as { stage: TriggerStage } | null;
  if (!raw) throw new Error(`no trigger ${graphId}`);
  if (raw.stage !== 'retired') return { graphId, was: raw.stage, stage: raw.stage, changed: false };
  const changed = setTriggerStage(db, graphId, 'live', now);
  return { graphId, was: 'retired', stage: 'live', changed };
}

/** Lint: a loop agent whose agent.yaml starts live (levels.start live) but whose trigger row is `retired` never ticks — the defect
 *  above. One error row per such agent, naming the door that fixes it. */
export function retiredLiveAgentFindings(rows: readonly { graphId: string; stage: TriggerStage }[], agents: readonly { id: string; trigger: string; levelStart: string | null }[]): { level: 'error'; code: 'trigger-retired-live-agent'; message: string }[] {
  const stage = new Map(rows.map(r => [r.graphId, r.stage]));
  return agents.filter(a => a.levelStart === 'live' && stage.get(a.trigger) === 'retired').map(a => ({
    level: 'error' as const, code: 'trigger-retired-live-agent' as const,
    message: `loop agent ${a.id} starts live (agent.yaml levels.start) but its trigger ${a.trigger} is retired — it never ticks · either revive it (eln loop trigger revive ${a.trigger} --yes) or say it is off (agent.yaml levels.start off)`,
  }));
}

/** Ids of the retired triggers — what a supervisor drops from beats, fires and open cases it reads elsewhere. */
export function retiredTriggerIds(db: Database): Set<string> {
  return new Set(listTriggers(db).filter(r => r.stage === 'retired').map(r => r.graphId));
}

/** True when a retry-wait row is due at `nowMs` (missing or unparseable `next_retry_at` is immediately due, never stuck). */
export function isRetryDue(nextRetryAt: unknown, nowMs: number): boolean {
  if (!nextRetryAt) return true;
  const dueMs = Date.parse(String(nextRetryAt));
  return !Number.isFinite(dueMs) || nowMs >= dueMs;
}

/** Non-retired triggers with a `retry-wait` row whose scheduled retry time has arrived. */
export function listDueRetryWait(db: Database, now = new Date()): FireRow[] {
  const nowMs = now.getTime();
  const rows = db.query(`SELECT f.* FROM graph_trigger_fires f
    JOIN graph_trigger_registry r ON r.graph_id = f.graph_id
    WHERE r.stage != 'retired' AND f.status = 'retry-wait'
    ORDER BY COALESCE(f.next_retry_at, f.updated_at, f.window) ASC, f.window ASC`).all() as Record<string, unknown>[];
  return rows.filter(raw => isRetryDue(raw.next_retry_at, nowMs)).map(fireFrom);
}

function windowDate(window: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(Number.isNaN(Date.parse(window)) ? new Date() : new Date(window)); // a manual run has no window: today
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${get('year')}${get('month')}${get('day')}`;
}

export function expandTemplate(template: string, vars: TriggerTickDeps['vars'], window: string, timeZone?: string): string {
  const out = template
    .replaceAll('{seatState}', vars.seatState)
    .replaceAll('{stateRoot}', vars.stateRoot)
    // RAIL-CANARY-AUTO-ROLLBACK: the installed build root (install.json · versions · current) — self-update defaultInstallRoot()
    .replaceAll('{installRoot}', join(homedir(), '.local', 'share', 'elanous'))
    .replaceAll('{window}', window)
    .replaceAll('{date}', windowDate(window, timeZone));
  return out.startsWith('~/') ? join(homedir(), out.slice(2)) : out;
}

/** The goal predicate: true only when the declared effect is observable for this window. */
export function goalHolds(decl: TriggerDecl, window: string, vars: TriggerTickDeps['vars']): { ok: boolean; why: string } {
  const path = expandTemplate(decl.goal.path, vars, window, decl.timeZone);
  if (!existsSync(path)) return { ok: false, why: `goal file missing: ${path}` };
  if (decl.goal.kind === 'world-sweep-proof') {
    try {
      const at = worldSweepProofAt(JSON.parse(readFileSync(path, 'utf8')));
      if (at === null) return { ok: false, why: `${path} has no valid host sweep result` };
      return { ok: at >= Date.parse(window), why: `${path} observed at ${new Date(at).toISOString()} (window ${window})` };
    } catch (error) {
      return { ok: false, why: `${path}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (decl.goal.kind === 'elan-canary-done') {
    try {
      const day = new Date(window).toISOString().slice(0, 10);
      const db = new Database(path, { readonly: true });
      try {
        const stored = db.query<{ row: string }, [string]>('SELECT row FROM days WHERE day = ?').get(day);
        const row = stored ? JSON.parse(stored.row) : null;
        return { ok: row?.status === 'done' && row.finishedAt != null, why: `${path} UTC ${day}: ${row?.status ?? 'missing'}` };
      } finally { db.close(); }
    } catch (error) {
      return { ok: false, why: `${path}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (decl.goal.kind === 'file-mtime') {
    const mtime = statSync(path).mtimeMs;
    return mtime >= Date.parse(window) ? { ok: true, why: `${path} updated ${new Date(mtime).toISOString()} ≥ window` }
      : { ok: false, why: `${path} last updated ${new Date(mtime).toISOString()} < window ${window}` };
  }
  const needle = expandTemplate(decl.goal.contains, vars, window, decl.timeZone);
  return readFileSync(path, 'utf8').split('\n').some(line => line.includes(needle))
    ? { ok: true, why: `${path} has a line containing ${needle}` } : { ok: false, why: `${path} has no line containing ${needle}` };
}

function setFire(db: Database, graphId: string, window: string, fields: FireUpdateFields, at: string, guard?: { status: FireStatus; attempt: number }): boolean {
  const keys = Object.keys(fields);
  const sql = `UPDATE graph_trigger_fires SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE graph_id = ? AND window = ?${guard ? ' AND status = ? AND attempt = ?' : ''}`;
  const params = [...keys.map(k => fields[k as keyof typeof fields] ?? null), at, graphId, window, ...(guard ? [guard.status, guard.attempt] : [])];
  return db.query(sql).run(...(params as Array<string | number | null>)).changes === 1;
}

function writeFireGuarded(db: Database, deps: TriggerTickDeps, graphId: string, window: string, fields: FireUpdateFields, at: string, guard?: { status: FireStatus; attempt: number }): boolean {
  return deps.writeFire ? deps.writeFire(graphId, window, fields, at, guard) : setFire(db, graphId, window, fields, at, guard);
}

function readOpenRows(db: Database, deps: TriggerTickDeps, graphId: string, statuses: readonly FireStatus[]): Record<string, unknown>[] {
  if (deps.readOpenFires) return deps.readOpenFires(graphId, statuses);
  const placeholders = statuses.map(() => '?').join(', ');
  return db.query(`SELECT * FROM graph_trigger_fires WHERE graph_id = ? AND status IN (${placeholders}) ORDER BY COALESCE(next_retry_at, updated_at, window) ASC, window ASC`).all(graphId, ...statuses) as Record<string, unknown>[];
}

function fireCause(row: TriggerRow, stored: unknown): FireCause {
  if (stored === 'predicate' || stored === 'max-wait' || stored === 'cron') return stored;
  return row.condition ? 'max-wait' : 'cron';
}

function memoFor(row: TriggerRow, deps?: TriggerTickDeps, cause?: FireCause) {
  const memo = deps?.memoPolicy === undefined ? triggerDeclDefaults().memo : deps.memoPolicy;
  // MEMO-SKIP-KEEPS-SIGNAL-FRESH (12-10 02:5x KST): a reflex run IS the freshness heartbeat its readers age-check (hand-pool →
  // the impl stage signal · stage-slots → the snapshot). Skipping it because its output repeated froze the impl signal 42 min >
  // signal_max_age_min 15 → stage-slots held impl at 16 «no-signal» under a 343 queue. Reflex = LLM 0 · seconds: no memo.
  if (!memo?.enabled || row.stage === 'retired' || row.lane === 'reflex' || memo.exempt.some(glob => glob.match(row.graphId))
    || (cause === 'predicate' && !memo.skipConditionFires)
    || (row.condition && someEvent(row.condition.predicate, () => true))) return null;
  return memo;
}

/** Cap for the current cadence. Sparse cron schedules and one-shot conditions have no safe skip. */
export function memoCaps(row: TriggerRow, now: Date, currentWindow?: string, deps?: TriggerTickDeps, cause?: FireCause) {
  const policy = triggerDeclDefaults().memo;
  const memo = memoFor(row, deps, cause);
  const tickMs = triggerTickSchedule.periodMin * 60_000;
  const windowMs = memo && row.cron
    ? currentWindow === undefined
      ? nextLoopWindow(row.cron, now.getTime() - 60_000, now.getTime() + memo.freshnessMs, row.timeZone)
      : Date.parse(currentWindow)
    : null;
  const next = memo && row.cron && typeof windowMs === 'number'
    ? nextLoopWindow(row.cron, windowMs, windowMs + memo.freshnessMs, row.timeZone) : null;
  const cadence = row.cron
    ? next !== null && typeof windowMs === 'number' ? next - windowMs : Infinity
    : row.condition?.onMaxWait === 'fire' && row.condition.maxWaitMin !== undefined && row.condition.cooldownMin <= row.condition.maxWaitMin
      && !row.condition.maxWaitAt && !row.condition.expiresAt
      ? tickMs + (row.condition.edgeRecheckMin ?? 0) * 60_000 : Infinity;
  // Counted from the last start: a cron row re-checks the deadline at every window (memoSkip), so only its missing next
  // window (sparse) forbids a skip; a condition row has no window ahead and keeps one cadence of latency in reserve.
  const reserve = row.cron ? (next !== null ? 0 : Infinity) : cadence;
  const effectiveMaxSkipMs = memo ? Math.max(0, Math.min(memo.maxSkipMs, memo.freshnessMs - reserve - 1)) : 0;
  return { caps: { policyMaxSkipMs: policy?.maxSkipMs ?? null, effectiveMaxSkipMs }, next };
}

async function memoAlarm(db: Database, row: TriggerRow, deps: TriggerTickDeps, events: TickEvent[], cause: FireCause): Promise<void> {
  const memo = memoFor(row, deps, cause);
  if (!memo) return;
  const repeated = readMemoStreak(db, row.graphId, memo.k);
  if (!repeated || repeated.last.status === 'done') return;
  try {
    if (!db.query('INSERT OR IGNORE INTO graph_trigger_memo_alarms VALUES (?, ?)').run(row.graphId, repeated.last.result_fp).changes) return;
  } catch (error) {
    warnMemo(error);
    return;
  }
  const summary = `same failure across ${repeated.streak} launches`;
  // LAND-TICK-FAIL-REASON-VISIBLE: the card names what failed — the last launch's recorded reason (the graph run reason · e.g.
  // «tick: exit 3: <stderr last line>») — or says no-reason aloud; before, the owner got only a fingerprint.
  const why = memoAlarmWhy(repeated.last.error);
  const failure = repeated.last.error ? `graph run ${repeated.last.status}: ${repeated.last.error}` : null;
  // a timed-out run is written down with its bare reason, any other failure with the run status in front
  const known = failure ? letterForCause(db, row.graphId, failure) ?? letterForCause(db, row.graphId, repeated.last.error!) : null;
  const card = known ? `${known} (same cause)` : await safeCard(deps, alarmSeat(row, deps.outcomeCc), `[graph-outcome alarm] ${row.graphId}: ${summary} · fingerprint ${repeated.last.result_fp} · why: ${why}`);
  if (!known && failure) keepLetter(db, row.graphId, card, alarmSeat(row, deps.outcomeCc), readTriggerLatestWindow(db, row.graphId), failure);
  const antigen = (require('./trigger-tick-immune.js') as typeof import('./trigger-tick-immune.js')).recordRetryStormAntigen({
    stateRoot: deps.vars.stateRoot,
    now: deps.now(),
    graphId: row.graphId,
    owner: row.owner,
    streak: repeated.streak,
    fingerprint: repeated.last.result_fp ?? '',
  });
  events.push({ graphId: row.graphId, event: 'outcome-alarm', cause, detail: `${summary} → ${card}${antigen.recorded ? ` · ${antigen.detail}` : ''}` });
}

/** The `· why:` of a repeated-failure card: the launch's reason capped at failure_why.max_chars · NO_REASON when it has none. */
function memoAlarmWhy(error: string | null | undefined): string {
  const text = error?.trim();
  if (!text) return NO_REASON;
  const max = triggerDeclDefaults().failureWhyMaxChars;
  return max === undefined ? text : clipWhy(text, max);
}

function memoLivenessKey(row: TriggerRow, deps: TriggerTickDeps, now: Date, window: string): string | null {
  if (!row.memoLiveness) return null;
  try {
    return JSON.stringify(row.memoLiveness.map(tick => {
      const path = expandTemplate(tick.path, deps.vars, window, row.timeZone);
      const mtime = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null;
      const up = mtime !== null && now.getTime() - mtime <= tick.freshMin * 60_000; // not-policy: unit conversion
      return [tick.path, mtime, up];
    }));
  } catch { return null; } // Unreadable input cannot authorize a skip.
}

function memoSkip(db: Database, row: TriggerRow, deps: TriggerTickDeps, reason: string | null, now: Date, window: string, cause: FireCause, liveness: string | null): string | null {
  if (row.memoLiveness && liveness === null) return null;
  const memo = memoFor(row, deps, cause);
  if (!memo || !deps.launcher?.root) return null;
  const wakes = reason?.matchAll(/(?:file=)?([^\s=·]+\/wake\.signal)(?=@|\s|$)/g);
  if (wakes && Array.from(wakes).some(match => existsSync(match[1]!))) return null;
  // An edge can disappear. Only a recurring max-wait fire can remain due after a condition skip.
  if (row.condition && !reason?.startsWith('max-wait:')) return null;
  const { caps: { effectiveMaxSkipMs }, next: nextWindow } = memoCaps(row, now, window, deps, cause);
  if (!effectiveMaxSkipMs) return null;
  const repeated = readMemoStreak(db, row.graphId, memo.k, effectiveMaxSkipMs, liveness ?? undefined);
  // Failures must never hide behind memo-skipped; only identical successful (`done`) runs skip.
  if (!repeated || repeated.last.status !== 'done') return null;
  const { last, streak, interval } = repeated;
  const graphPath = deps.launcher.graphPath?.(row.file) ?? pinnedGraphPath(deps.launcher.root, row.file);
  const modified = statSync(graphPath, { throwIfNoEntry: false })?.mtimeMs;
  // An edit is EITHER a content change (digest differs, whatever the mtime) OR a moved mtime (forward or back, same bytes).
  // A row launched before these columns (NULL digest or mtime) is treated as changed: the next window runs once and records both.
  const edited = modified === undefined || last.graph_hash == null || last.graph_mtime == null
    || modified !== last.graph_mtime || graphDigest(graphPath) !== last.graph_hash;
  if (graphPath !== last.graph_path || edited) return null;
  // C1: freshness counts from the last actual START (fire), never its end — a long run ending late must not buy an extra
  // skipped window (00:00 start · 00:06 end must not skip 00:10 and fire at 00:16 · review #43832).
  const started = Date.parse(last.started_at);
  // An irregular cron may have a longer gap ahead. Never close the last window before the deadline.
  if (nextWindow !== null) {
    const tickMs = triggerTickSchedule.periodMin * 60_000;
    const nextTick = Math.ceil(nextWindow / tickMs) * tickMs;
    if (nextTick > started + memo.freshnessMs) return null;
  }
  const delay = Math.min(effectiveMaxSkipMs, interval * 2 ** (streak - memo.k + 1));
  const next = started + delay;
  return now.getTime() < next ? `memo: ${streak} same · next >= ${new Date(next).toISOString()}` : null;
}

function bindDispatch(db: Database, row: TriggerRow, window: string, attempt: number, at: string, deps: TriggerTickDeps, events: TickEvent[]): string | null {
  // Run identity goes through the existing binding SSOT: same (trigger, window#attempt) → same runId.
  const triggerId = `${row.condition ? 'condition' : 'cron'}:${row.graphId}`;
  const bindOpts = { registryRoot: deps.vars.stateRoot, stateRoot: deps.vars.stateRoot };
  let binding: ReturnType<typeof registerGraphTriggerDispatchBinding>;
  try {
    binding = registerGraphTriggerDispatchBinding({ triggerId, dedupeKey: `${window}#${attempt}`, graphId: row.graphId }, bindOpts);
    // A reused binding means this (window, attempt) already started a run once (crash recovery re-dispatch, or a
    // retry landing on an old key): the graph runner refuses an existing run id, so bind a fresh one (11-25 op-pulse).
    for (let n = 2; !binding.created; n++)
      binding = registerGraphTriggerDispatchBinding({ triggerId, dedupeKey: `${window}#${attempt}~${n}`, graphId: row.graphId }, bindOpts);
  } catch (error) {
    // TRIGGER-TICK-LOCK-SPIRAL: a binding that cannot be written (db locked) must not leave the claimed fire `running` with no
    // run id (12-08: 1,890 such orphans fed the spiral). The window goes back to retry-wait without spending the attempt.
    const why = error instanceof Error ? error.message : String(error);
    const retryAt = new Date(deps.now().getTime() + (deps.launcher?.timeouts.deferSec ?? row.backoffSec[0] ?? 60) * 1000).toISOString();
    try {
      if (writeFireGuarded(db, deps, row.graphId, window, { status: 'retry-wait', attempt: attempt - 1, next_retry_at: retryAt, error: `deferred: binding: ${why}` }, at, { status: 'running', attempt }))
        events.push({ graphId: row.graphId, window, event: 'deferred', detail: `dispatch binding failed (${why}) — retry at ${retryAt}, attempt not spent` });
    } catch (writeError) {
      // Both writes failed: the claim stays `running` with no run id (the crash path recovers it after the goal deadline) —
      // the tick must not report success over it, so the failure goes up (the tick's beat and loop-log carry it).
      const msg = writeError instanceof Error ? writeError.message : String(writeError);
      events.push({ graphId: row.graphId, window, event: 'retry-write-error', detail: msg });
      throw new Error(`trigger ${row.graphId} window ${window}: dispatch binding failed (${why}) and the retry-wait write failed (${msg}) — claim left for crash recovery`);
    }
    debug.log('loops.trigger-registry', 'binding-deferred', { graphId: row.graphId, window, attempt, why }, { level: 'warn' });
    return null;
  }
  try {
    if (!writeFireGuarded(db, deps, row.graphId, window, { run_id: binding.runId }, at, { status: 'running', attempt })) return null;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    events.push({ graphId: row.graphId, window, event: 'retry-write-error', detail: why });
    debug.log('loops.trigger-registry', 'retry-write-error', { graphId: row.graphId, window, attempt, why }, { level: 'warn' });
    return null;
  }
  return binding.runId;
}

function deferAgentTick(db: Database, row: TriggerRow, window: string, attempt: number, deps: TriggerTickDeps, events: TickEvent[], cause: FireCause, why: string): void {
  const now = deps.now(); const at = now.toISOString();
  const retryAt = new Date(now.getTime() + (deps.launcher?.timeouts.deferSec ?? row.backoffSec[0] ?? 60) * 1000).toISOString();
  const deferred = db.transaction(() => {
    const changed = setFire(db, row.graphId, window, { status: 'retry-wait', attempt: attempt - 1, next_retry_at: retryAt, run_id: null, error: `deferred: run_concurrency ${why}` }, at, { status: 'running', attempt });
    if (changed) db.query('INSERT OR IGNORE INTO tick_waits VALUES (?, ?)').run(row.graphId, at);
    return changed;
  }).immediate();
  if (deferred) events.push({ graphId: row.graphId, window, event: 'deferred', cause, detail: why });
}

async function dispatch(db: Database, row: TriggerRow, window: string, attempt: number, deps: TriggerTickDeps, events: TickEvent[], retry = false, onMemoSkip?: () => void): Promise<void> {
  const now = deps.now();
  const at = now.toISOString();
  const fire = db.query<{ reason: string | null; cause: string | null; event_input: string | null }, [string, string]>(
    'SELECT reason, cause, event_input FROM graph_trigger_fires WHERE graph_id = ? AND window = ?').get(row.graphId, window);
  const reason = fire?.reason ?? null;
  const cause = fireCause(row, fire?.cause);
  // Recheck at the dispatch door, including retries queued before the install finished.
  if (fire?.event_input) {
    try {
      const fields = JSON.parse(fire.event_input) as Record<string, unknown>;
      const match = typeof fields.recovery_key === 'string' && /^leverage retry ([0-9a-f]{40})$/i.exec(fields.recovery_key);
      const installed = match ? (deps.probes?.facts ? deps.probes.facts()['rail.installedSha']
        : (require('../version/install-info.js') as typeof import('../version/install-info.js')).currentInstallInfo().commit) : undefined;
      if (match && typeof installed === 'string' && /^[0-9a-f]{7,40}$/i.test(installed)) {
        const { runGitCommand } = require('../git-fs/runner.js') as typeof import('../git-fs/runner.js');
        if (runGitCommand(join(deps.vars.seatState, '../repo.git'), ['merge-base', '--is-ancestor', match[1]!, installed]).status === 0) {
          const why = `already installed: ${match[1]} is in ${installed}`;
          if (writeFireGuarded(db, deps, row.graphId, window, { status: 'stale-skipped', next_retry_at: null, error: why }, at, { status: 'running', attempt }))
            events.push({ graphId: row.graphId, window, event: 'stale-skipped', cause, detail: why });
          return;
        }
      }
    } catch { /* Unknown installation or unreadable history must not count as installed. */ }
  }
  // A hand-started tick is outside the launch ledger. Do not launch a shim that
  // would silently skip it: keep the original capacity wait until it releases.
  if (row.loopAgent) {
    const { agentHome } = require('../loop-agent/memory.js') as typeof import('../loop-agent/memory.js');
    if (readHeldTick(agentHome(deps.vars.stateRoot, row.loopAgent), now.getTime())) {
      deferAgentTick(db, row, window, attempt, deps, events, cause, 'agent tick locked');
      return;
    }
  }
  const liveness = deps.launcher ? memoLivenessKey(row, deps, now, window) : null;
  const skipped = deps.launcher && !retry ? memoSkip(db, row, deps, reason, now, window, cause, liveness) : null;
  if (skipped) {
    const closeWindow = db.transaction(() => {
      const claimed = db.query(`UPDATE graph_trigger_fires SET status = 'memo-skipped', attempt = 0, reason = ?, updated_at = ?, memo_skipped_at = ?
        WHERE graph_id = ? AND window = ? AND status = 'running' AND attempt = ? AND run_id IS NULL`).run(skipped, at, at, row.graphId, window, attempt).changes;
      if (claimed) onMemoSkip?.();
      return claimed;
    });
    if (closeWindow()) {
      events.push({ graphId: row.graphId, window, event: 'memo-skipped', cause, detail: skipped });
      await memoAlarm(db, row, deps, events, cause);
    }
    return;
  }
  const input: TriggerRunInput = { ...(fire?.event_input ? JSON.parse(fire.event_input) : {}), graphId: row.graphId, window, stage: row.stage, attempt,
    shadowDir: join(deps.vars.stateRoot, 'loops', 'shadow', row.graphId), vars: deps.vars, ...(reason ? { reason } : {}) };
  if (deps.launcher) {
    if (!retry) await memoAlarm(db, row, deps, events, cause);
    await launch(db, row, window, attempt, input, deps.launcher, deps, events, cause, liveness);
    return;
  }
  const runId = bindDispatch(db, row, window, attempt, at, deps, events);
  if (!runId) return;
  let result: TickRunResult;
  try { result = await deps.runGraph(row, input, runId); }
  catch (error) { result = { status: 'failed', runId, error: error instanceof Error ? error.message : String(error) }; }
  const after = deps.now().toISOString();
  if (result.status === 'done' && row.loopAgent) {
    const { readAgentTickResult } = require('../loop-agent/trigger-tick-receipt.js') as typeof import('../loop-agent/trigger-tick-receipt.js');
    const receipt = readAgentTickResult(deps.vars.stateRoot, row.graphId, runId, row.loopAgent);
    if (receipt !== 'ran') {
      deferAgentTick(db, row, window, attempt, deps, events, cause, receipt === 'locked' ? 'agent tick locked' : 'agent tick receipt unknown');
      return;
    }
    db.query('DELETE FROM tick_waits WHERE graph = ?').run(row.graphId);
  }
  if (result.status === 'done') {
    const checkAt = new Date(deps.now().getTime() + row.goalDeadlineMin * 60_000).toISOString();
    try {
      if (!writeFireGuarded(db, deps, row.graphId, window, { status: 'dispatched', dispatched_at: after, check_at: checkAt, next_retry_at: null, error: null }, after, { status: 'running', attempt })) return;
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      events.push({ graphId: row.graphId, window, event: 'retry-write-error', detail: why });
      debug.log('loops.trigger-registry', 'retry-write-error', { graphId: row.graphId, window, attempt, why }, { level: 'warn' });
      return;
    }
    events.push({ graphId: row.graphId, window, event: 'fired', cause, detail: `attempt ${attempt} run ${runId}` });
    return;
  }
  await fail(db, row, window, attempt, `graph run ${result.status}${result.error ? `: ${result.error}` : ''}`, deps, events);
}

/**
 * The open launches that hold a slot: a live runner, or a reservation without a PID (it holds its slot until the collect step
 * closes it (done · lost) — never by age alone: a spawn still in flight past LAUNCH_PID_GRACE_MS would otherwise share its slot
 * with the next launch · #43815 review). A recorded runner that is gone holds nothing.
 */
function slotHolders(db: Database, launcher: Pick<TriggerLauncher, 'alive'>): (SlotHolder & { row: LaunchRow })[] {
  const out: (SlotHolder & { row: LaunchRow })[] = [];
  const reflex = reflexGraphIds(db);
  for (const l of openLaunches(db)) {
    const lane: TriggerLane = reflex.has(l.graphId) ? 'reflex' : 'think';
    const attempt = l.attempt;
    if (l.pid !== null && l.pidStartedAt !== null) {
      if (launcher.alive(l.pid, l.pidStartedAt)) out.push({ graphId: l.graphId, live: true, lane, attempt, row: l });
    } else out.push({ graphId: l.graphId, live: false, lane, attempt, row: l });
  }
  return out;
}

/** TWO-TIER-CLOCK-REFLEX-THINK: the registered triggers that declare `loop.lane: reflex` (the lane a slot holder counts in). */
function reflexGraphIds(db: Database): Set<string> {
  const out = new Set<string>();
  for (const r of db.query(`SELECT graph_id, decl_json FROM graph_trigger_registry WHERE decl_json LIKE '%"lane":"reflex"%'`).all() as { graph_id: string; decl_json: string }[]) {
    try { if ((JSON.parse(r.decl_json) as { lane?: unknown }).lane === 'reflex') out.add(r.graph_id); } catch { /* malformed row: think */ }
  }
  return out;
}

/**
 * TRIGGER-SUPERVISOR-RESERVED-SLOTS starvation alarm: a supervisor graph whose window has been deferred by the cap for longer
 * than `lag_min` sheds the newest ordinary runs (up to `shed_max`, exact pid ⊕ start time through launcher.stop — the run's own
 * collect step then retries it) and cards `card_to` once per window. Source: 12-09 06:15→08:2x KST train-manager had no tick
 * while hq_max 12 stayed full of ordinary runs; landing fell to 7–9/h.
 */
function supervisorStarvation(db: Database, rows: readonly TriggerRow[], deps: TriggerTickDeps, events: TickEvent[]): (() => Promise<void>) | null {
  // Synchronous up to the cards: a tick's first claim must stay synchronous (overlapping ticks dedupe on it) — the cards are
  // returned as one deferred step the tick awaits after its rows.
  const launcher = deps.launcher;
  const reserve = launcher?.timeouts.reserve;
  if (!launcher || !reserve) return null;
  const nowMs = deps.now().getTime();
  const supervisors = new Set(reserve.graphs);
  const starved: { graphId: string; window: string; lagMin: number; carded: boolean }[] = [];
  for (const row of rows) {
    if (!supervisors.has(row.graphId)) continue;
    for (const f of listFires(db, row.graphId, 5)) {
      if (f.status !== 'retry-wait' || !String(f.error ?? '').startsWith('deferred: run_concurrency')) continue;
      const lagMin = (nowMs - Date.parse(f.window)) / 60_000;
      if (lagMin > reserve.lagMin) { starved.push({ graphId: row.graphId, window: f.window, lagMin: Math.round(lagMin), carded: !!f.card }); break; }
    }
  }
  if (!starved.length) return null;
  const at = deps.now().toISOString();
  // a reflex run holds no think slot, so shedding it frees nothing for the starved supervisor (TWO-TIER-CLOCK-REFLEX-THINK) ·
  // SUPERVISOR-RESERVE-RESHAPE: under `partition` an ordinary run never holds a reserve slot either — the card stays, the shed goes
  // (12-11 fleet-conductor was killed 23× «shed: supervisor starvation (res-burst-lease 60m > 20m)» for a slot it did not hold).
  const ordinary = reserve.mode === 'partition' ? [] : slotHolders(db, launcher).filter(h => h.live && h.lane !== 'reflex' && !supervisors.has(h.graphId) && !deps.tickStages?.get(h.graphId)?.dedicated)
    .sort((a, b) => Date.parse(b.row.startedAt) - Date.parse(a.row.startedAt));
  const shed: string[] = [];
  let treatmentAttempts = 0;
  for (const h of ordinary.slice(0, reserve.shedMax)) {
    const why = `shed: supervisor starvation (${starved.map(s => `${s.graphId} ${s.lagMin}m`).join(', ')} > ${reserve.lagMin}m)`;
    const { supervisorStarvedFirstAid } = require('./trigger-supervisor-immune.js') as typeof import('./trigger-supervisor-immune.js');
    const aid = supervisorStarvedFirstAid({ stateRoot: deps.vars.stateRoot, now: deps.now(),
      pid: h.row.pid!, pidStartedAt: h.row.pidStartedAt!, graphId: h.graphId, runId: h.row.runId,
      priorInTick: treatmentAttempts++, reason: why,
      stop: () => launcher.stop(h.row.pid!, h.row.pidStartedAt!, { graphId: h.graphId, runId: h.row.runId }),
      alive: () => launcher.alive(h.row.pid!, h.row.pidStartedAt!),
    });
    if (!aid.stopped) continue;
    const stopped = aid.detail;
    finishLaunch(db, h.row.runId, 'killed', at, `${why} — ${stopped}`);
    shed.push(`${h.graphId}(${h.row.runId.slice(0, 8)})`);
    events.push({ graphId: h.graphId, window: h.row.window, event: 'shed', detail: `${why} — ${stopped}` });
  }
  const toCard: { graphId: string; window: string; detail: string }[] = [];
  for (const s of starved) {
    const detail = `supervisor ${s.graphId} deferred ${s.lagMin}m > ${reserve.lagMin}m by the run cap · shed ${shed.length ? shed.join(' ') : 'none (no ordinary live run)'}`;
    events.push({ graphId: s.graphId, window: s.window, event: 'supervisor-starved', detail });
    debug.log('loops.trigger-registry', 'supervisor-starved', { graphId: s.graphId, window: s.window, lagMin: s.lagMin, shed }, { level: 'warn' });
    if (!s.carded) toCard.push({ graphId: s.graphId, window: s.window, detail }); // one card per starved window; the shed repeats
  }
  return toCard.length ? async () => {
    for (const c of toCard) {
      const card = await safeCard(deps, reserve.cardTo, `[TRIGGER-SUPERVISOR-STARVED] ${c.detail}`);
      setFire(db, c.graphId, c.window, { card }, deps.now().toISOString());
    }
  } : null;
}

const paceExhausted = 'run_concurrency.start_rate pacing budget exhausted';

function startDelay(db: Database, pace: TriggerTickDeps['pacing'], now: number) {
  if (!pace) return 0;
  const last = db.query<{ ms: number }, []>('SELECT ms FROM trigger_start_clock WHERE id=1').get();
  if (last && !Number.isSafeInteger(last.ms)) throw new Error('Unreadable trigger start clock');
  const inflight = db.query<{ ms: number }, []>('SELECT ms FROM trigger_start_clock WHERE id=2').get();
  if (inflight && !Number.isSafeInteger(inflight.ms)) throw new Error('Unreadable trigger start clock');
  if (inflight && inflight.ms > now) {
    const wait = Math.min(pace.gapMs, inflight.ms - now);
    return now + wait > pace.until ? paceExhausted : wait;
  }
  const next = last ? Math.max(now, last.ms + pace.gapMs) : now;
  return next > pace.until ? paceExhausted : next - now;
}

function completeStartClock(db: Database, deps: TriggerTickDeps, leaseMs: number | null): void {
  if (!deps.pacing) return;
  const now = deps.now().getTime();
  const prev = db.query<{ ms: number }, []>('SELECT ms FROM trigger_start_clock WHERE id=1').get();
  db.query('INSERT OR REPLACE INTO trigger_start_clock VALUES (1, ?)').run(prev ? Math.max(prev.ms, now) : now);
  if (leaseMs !== null) db.query('DELETE FROM trigger_start_clock WHERE id=2 AND ms=?').run(leaseMs);
}

function clearStartInflight(db: Database, deps: TriggerTickDeps, leaseMs: number | null): void {
  if (!deps.pacing || leaseMs === null) return;
  db.query('DELETE FROM trigger_start_clock WHERE id=2 AND ms=?').run(leaseMs);
}

// The slot and the launch/isolated-child intent commit together, holding an in-flight lease
// until the real spawn finishes so a slow spawn cannot be overtaken. Never hold the SQLite
// writer while sleeping. A racing pass must read the winner's state again after waking.
async function reserveStart(db: Database, deps: TriggerTickDeps, claim: (at: string) => boolean | null | string,
  leaseRef?: { ms: number | null }) {
  const pace = deps.pacing;
  for (;;) {
    const result = db.transaction(() => {
      const now = deps.now().getTime();
      const wait = startDelay(db, pace, now);
      if (typeof wait === 'string') return wait;
      if (wait > 0) return { wait, now };
      const ok = claim(new Date(now).toISOString());
      if (pace && ok === true) {
        const leaseUntil = now + Math.max(pace.gapMs * 4, pace.leaseMs);
        db.query('INSERT OR REPLACE INTO trigger_start_clock VALUES (2, ?)').run(leaseUntil);
        if (leaseRef) leaseRef.ms = leaseUntil;
      }
      return ok;
    }).immediate();
    if (!result || typeof result !== 'object') return result;
    const before = Date.now();
    if (deps.sleep) await deps.sleep(result.wait); // Wait for the shared launch gap or in-flight lease before retrying.
    else await new Promise<void>(resolve => setTimeout(resolve, result.wait)); // Apply the same pacing with the real clock.
    if (pace) pace.sleptMs += Date.now() - before;
    if (deps.now().getTime() <= result.now) return 'run_concurrency.start_rate clock did not advance';
  }
}

/**
 * TRIGGER-TICK-NONBLOCKING: start the run detached and return. The graph file is resolved against the root pinned at tick start
 * (versions/<sha> behind `current`): missing → the window is deferred `defer_sec` without spending an attempt (a rail swap is not
 * a failure). The launch row is claimed first (one open launch per trigger · window · attempt) so a racing tick starts nothing.
 */
async function launch(db: Database, row: TriggerRow, window: string, attempt: number, input: TriggerRunInput,
  launcher: TriggerLauncher, deps: TriggerTickDeps, events: TickEvent[], cause: FireCause, liveness: string | null): Promise<void> {
  const now = deps.now(); let at = now.toISOString();
  const graphPath = launcher.root ? launcher.graphPath?.(row.file) ?? pinnedGraphPath(launcher.root, row.file) : null;
  const defer = (why: string, retryAt: string, detail = why): void => {
    if (!setFire(db, row.graphId, window, { status: 'retry-wait', attempt: attempt - 1, next_retry_at: retryAt, run_id: null, error: `deferred: ${why}` }, at, { status: 'running', attempt })) return;
    deps.putOff?.set(row.graphId, why);
    events.push({ graphId: row.graphId, window, event: 'deferred', cause, detail: `${detail} — retry at ${retryAt}, attempt not spent` });
    debug.log('loops.trigger-registry', 'deferred', { graphId: row.graphId, window, attempt, why });
  };
  if (!graphPath || !existsSync(graphPath)) {
    const why = graphPath ? `graph file missing at ${graphPath}` : 'package root does not resolve';
    defer(why, new Date(now.getTime() + launcher.timeouts.deferSec * 1000).toISOString(), `${why} (rail swap?)`);
    return;
  }
  const lane: TriggerLane = row.lane === 'reflex' ? 'reflex' : 'think';
  const timeoutSec = runTimeoutSec(launcher.timeouts, row.graphId, row.goalDeadlineMin, lane);
  // a holder object, not a `let`: atCapacity sets it inside a closure (TS keeps a closure-assigned `let` narrowed to its initial null)
  const forcedRef: { v: { streak: number; refused: string; starvedAfter: number } | null } = { v: null };
  const groupRef: { v: string | null } = { v: null };
  const wayRef: { v: LaunchWay } = { v: 'gate' };
  const atCapacity = (): boolean => {
    const reason = tickRoom(db, deps, row.graphId, false);
    if (reason === previousTick && !row.condition?.coalescePending) {
      setFire(db, row.graphId, window, { status: 'stale-skipped', error: reason, run_id: null }, at, { status: 'running', attempt });
      events.push({ graphId: row.graphId, window, event: 'skipped-in-flight', detail: reason });
      return true;
    }
    if (reason) { defer(reason, at); return true; }
    // tickRoom reserved this runner independently, including wrapper handoff and single flight.
    const stage = deps.tickStages?.get(row.graphId);
    if (deps.tickLimit && stage?.dedicated) { wayRef.v = stage.name === SHORT ? 'short' : 'slot'; return false; }
    // TRIGGER-SUPERVISOR-RESERVED-SLOTS: a supervisor graph (run_concurrency.supervisor_reserve) admits into its own slots.
    // TWO-TIER-CLOCK-REFLEX-THINK: a reflex trigger admits in its own lane; a think trigger counts think holders only.
    // TRIGGER-LAUNCH-CAP: the host already started start_rate.max runs in the window → defer to the next tick (attempt kept).
    // First attempts for supervisors and declared capacity graphs can use the reserved start share.
    // The open-run slot check still applies the graph's own lane and supervisor classification.
    const supervisor = attempt <= 1 && (launcher.timeouts.reserve?.graphs.includes(row.graphId) ?? false);
    const capacity = attempt <= 1 && (launcher.timeouts.startRate?.capacityReserve?.includes(row.graphId) ?? false);
    // SHED-KEEPS-ITS-ORDER: under the load brake the listed graphs take any free start, including a retry (12-23
    // 10:00–12:20: two starts a minute were left for some 30 supervisors, and the conductor that places the fleet's work finished 3 of 22 windows).
    const ahead = shedFirst(deps).includes(row.graphId);
    // TRIGGER-START-RATE-DEFERS-GATE-DESK: a desk or train first attempt takes the supervisor start share ahead of the others.
    const priority = attempt <= 1 && (launcher.timeouts.startRate?.priorityReserve?.includes(row.graphId) ?? false);
    const reservedStart = supervisor || capacity || priority || ahead;
    // GATE-DESK-DISPATCH-STARVED: a reflex run (bounded by reflex_lane.max ⊕ its run cap) skips the start gate when the pack says so —
    // in the ordinary share it sat behind every reserve start of the pass (gate-desk 0 passes 02:56Z→03:40Z 12-11).
    const startExempt = lane === 'reflex' && !!launcher.timeouts.reflex?.startRateExempt;
    // TRIGGER-GROUPS-OWNER-BUDGET: an ordinary start also stays inside its group's budget for the window — a group at its budget
    // defers and the ordinary share stays open for the other groups (the global start gate below stays the safety cap).
    wayRef.v = startExempt ? 'reflex' : ahead || capacity ? 'first' : supervisor || priority ? 'reserve' : 'gate';
    const groupVerdict = startExempt || reservedStart ? null : deps.launchGroups?.admit(row) ?? null;
    groupRef.v = groupVerdict?.group ?? null;
    const groupRefused = groupVerdict?.refused ?? null;
    let capped = startExempt ? null : groupRefused ?? deps.launchBudget?.admit(reservedStart, capacity || ahead, priority) ?? null;
    // TRIGGER-ORDINARY-SHARE-STARVATION C3: an ordinary trigger refused `starved_after` windows in a row since its last start gets one
    // start over the share — while the shared ledger holds fewer than force_max forced starts in the start_rate window (re-read inside
    // the claim transaction · recorded with the claim). Only the start gate is passed over: the lane / hq_max check below still holds.
    forcedRef.v = null;
    const own = deps.launchBudget?.shedding ? launcher.timeouts.startRate?.shed?.own : undefined;
    const ownMember = !!own?.graphs.includes(row.graphId);
    const since = new Date(deps.now().getTime() - (launcher.timeouts.startRate?.windowSec ?? 0) * 1000).toISOString();
    const ownStarted = ownMember && !!db.query('SELECT 1 FROM graph_trigger_launches WHERE graph_id = ? AND started_at > ?').get(row.graphId, since);
    // The place is the graph's own, so its group's budget does not close it and does not pay for it.
    if (capped && ownMember && !ownStarted && own) {
      const n = (db.query("SELECT COUNT(*) AS n FROM graph_trigger_launches WHERE way = 'own' AND started_at > ?").get(since) as { n: number }).n;
      if (n < own.max) { capped = null; wayRef.v = 'own'; groupRef.v = null; }
    }
    const aging = launcher.timeouts.startRate?.aging;
    // CAPACITY-GRAPH-SHED-STARVED: a capacity graph (start_rate.capacity_reserve) whose first attempt meets a full total (shed · the
    // dedicated starts have their own limits) takes its forced start at once — it adds the hosts whose absence keeps the HQ loaded, so
    // waiting starved_after whole windows only feeds the load (12-14 04:27–04:57Z: four spot windows coalesced while msb1 dropped
    // out · the spot door ran 05:14). The same force_max bound holds for every graph.
    // A group over its own budget is not starved by others — its members are not forced over the share (split the group instead).
    if (capped && !groupRefused && !ownStarted && !deps.deferForcedStarts && aging && launcher.timeouts.startRate) {
      const streak = capDeferredSinceLastStart(db, row.graphId);
      const starvedAfter = capacity ? 0 : aging.starvedAfter;
      if (streak >= starvedAfter && recentForcedStarts(db, deps.now().getTime(), launcher.timeouts.startRate.windowSec) < aging.forceMax) {
        forcedRef.v = { streak, refused: capped, starvedAfter }; wayRef.v = 'forced'; capped = null;
      }
    }
    if (capped && turnHolder(db) === row.graphId) { capped = null; wayRef.v = 'first'; forcedRef.v = null; }
    if (capped) { deps.launchHeld?.set(row.graphId, capped); defer(capped, at); return true; }
    const verdict = admitLaneLaunch(launcher.timeouts, row.graphId, lane, slotHolders(db, launcher).filter(h => !deps.tickStages?.get(h.graphId)?.dedicated), attempt);
    if (verdict.ok) return false;
    defer(verdict.why, at);
    return true;
  };
  // Avoid creating a dispatch binding on every deferred tick. The binding uses its own DB connection.
  if (atCapacity()) return;
  if (startDelay(db, deps.pacing, now.getTime()) === paceExhausted) { defer(paceExhausted, at); return; }
  const runId = bindDispatch(db, row, window, attempt, at, deps, events);
  if (!runId) return;
  const launchKey = launchKeyOf(row.graphId, window, attempt);
  // Recheck and reserve under one write lock, including slots whose spawn hasn't reported a PID yet.
  const leaseRef: { ms: number | null } = { ms: null };
  const claimed = await reserveStart(db, deps, stamp => {
    at = stamp;
    if (atCapacity()) return null;
    const ok = claimLaunch(db, { runId, graphId: row.graphId, window, attempt, launchKey, graphPath,
      startedAt: at, timeoutSec, inputJson: JSON.stringify(input), way: wayRef.v }, liveness);
    // A child can close its launch before start() returns. Reserve independently
    // of launch status until the same row is replaced by the verified group.
    if (ok && deps.tickLimit) db.query('INSERT INTO tick_groups VALUES (?, ?, NULL, ?)').run(runId, row.graphId, at);
    if (ok && !deps.tickStages?.get(row.graphId)?.dedicated) deps.launchBudget?.take();
    if (ok && forcedRef.v) recordForcedStart(db, runId, row.graphId, at);
    if (ok && groupRef.v) recordGroupStart(db, runId, groupRef.v, at);
    return ok;
  }, leaseRef);
  if (typeof claimed === 'string') { defer(claimed, deps.now().toISOString()); return; }
  if (claimed === null) return;
  if (!claimed) {
    events.push({ graphId: row.graphId, window, event: 'deduped', detail: `launch ${launchKey} already open` });
    return;
  }
  const stored = readLaunch(db, runId)!;
  let proc: LaunchedProcess;
  try { proc = await launcher.start(stored); }
  catch (error) {
    const why = `launch failed: ${error instanceof Error ? error.message : String(error)}`;
    db.transaction(() => {
      finishLaunch(db, runId, 'failed', deps.now().toISOString(), why);
      if (deps.tickLimit) db.query('DELETE FROM tick_groups WHERE id = ? AND pid IS NULL').run(runId);
      clearStartInflight(db, deps, leaseRef.ms);
    }).immediate();
    if (forcedRef.v) dropForcedStart(db, runId); // TRIGGER-ORDINARY-SHARE-STARVATION: a failed spawn is not a start — the next starved one may take it
    if (groupRef.v) dropGroupStart(db, runId);
    await fail(db, row, window, attempt, why, deps, events);
    return;
  }
  db.transaction(() => {
    recordLaunchPid(db, runId, proc.pid, proc.pidStartedAt);
    if (deps.tickLimit) db.query('INSERT OR REPLACE INTO tick_groups VALUES (?, ?, ?, ?)').run(runId, row.graphId, proc.pid, proc.pidStartedAt);
    completeStartClock(db, deps, leaseRef.ms);
  }).immediate();
  const f = forcedRef.v;
  if (f) {
    events.push({ graphId: row.graphId, window, event: 'starved-force-start', detail: `${f.streak} cap-deferred windows since its last start ≥ starved_after ${f.starvedAfter} — one start over the share (${f.refused}) · run ${runId}` });
    debug.log('loops.trigger-registry', 'starved-force-start', { graphId: row.graphId, window, runId, streak: f.streak, refused: f.refused }, { level: 'warn' });
  }
  setFire(db, row.graphId, window, { dispatched_at: at }, at, { status: 'running', attempt });
  events.push({ graphId: row.graphId, window, event: 'launched', cause, detail: `attempt ${attempt} run ${runId} pid ${proc.pid} · timeout ${timeoutSec}s` });
  debug.log('loops.trigger-registry', 'launched', { graphId: row.graphId, window, attempt, runId, pid: proc.pid, timeoutSec, graphPath, cause });
}

/** Runner gone without a report for this long after its launch → lost (covers a tick that died between claim and pid). */
const LAUNCH_PID_GRACE_MS = 60_000; // Source: one nexus beat (pulse.every_sec 60) — the next tick sees the pid or none.

/**
 * TRIGGER-TICK-NONBLOCKING: the next tick collects a launched run from its ledger row. done → the window waits for its goal
 * (dispatched · check_at) · failed / lost → the registry's retry ladder · alive past its timeout → exact process-group stop and
 * an exception card (no retry: a hung run is the owner's to look at) · alive inside it → nothing (the in-flight hold keeps
 * the trigger from starting a second run).
 */
async function readRunLedgerStatus(deps: TriggerTickDeps, graphId: string, runId: string): Promise<string | null> {
  const fromLauncher = deps.launcher?.ledgerStatus?.(graphId, runId) ?? null;
  if (fromLauncher) return fromLauncher;
  try {
    // A missing ledger is common while a detached runner starts; don't load the whole runner just to find it absent.
    const bytes = readFileSync(graphRunPath(graphId, runId, deps.vars.stateRoot), 'utf8');
    const { readGraphRun } = await import('../graph-runner/runner.js');
    return readGraphRun(graphId, runId, deps.vars.stateRoot, bytes).status ?? null;
  } catch { return null; }
}

async function collectLaunch(db: Database, row: TriggerRow, window: string, attempt: number, l: LaunchRow, launcher: TriggerLauncher,
  deps: TriggerTickDeps, events: TickEvent[], cause: FireCause): Promise<void> {
  const now = deps.now(); const at = now.toISOString();
  let status = l.status; let error = l.error;
  if (status === 'running') {
    const ledgerEarly = await readRunLedgerStatus(deps, row.graphId, l.runId);
    if (ledgerEarly === 'done') {
      status = 'done';
      error = null;
      finishLaunch(db, l.runId, 'done', at, null);
    } else {
      const ageMs = now.getTime() - Date.parse(l.startedAt);
      const alive = l.pid !== null && l.pidStartedAt !== null ? launcher.alive(l.pid, l.pidStartedAt) : ageMs < LAUNCH_PID_GRACE_MS;
      if (alive) {
        if (ageMs <= l.timeoutSec * 1000) return;
        const stopped = l.pid !== null && l.pidStartedAt !== null
          ? launcher.stop(l.pid, l.pidStartedAt, { graphId: row.graphId, runId: l.runId, timedOut: true })
          : 'no pid recorded';
        const why = `run timeout: ${l.runId} ran ${Math.round(ageMs / 1000)}s > ${l.timeoutSec}s — ${stopped}`;
        finishLaunch(db, l.runId, 'killed', at, why);
        events.push({ graphId: row.graphId, window, event: 'run-timeout', detail: why });
        debug.log('loops.trigger-registry', 'run-timeout', { graphId: row.graphId, window, runId: l.runId, pid: l.pid, ageSec: Math.round(ageMs / 1000), timeoutSec: l.timeoutSec, stopped }, { level: 'warn' });
        await fail(db, row, window, attempt, why, deps, events, { final: true });
        return;
      }
      const ledger = launcher.ledgerStatus?.(row.graphId, l.runId) ?? null;
      status = ledger === 'done' ? 'done' : 'lost';
      const reapedNode = status === 'lost' ? launcher.stopActiveNode?.(row.graphId, l.runId) ?? null : null;
      error = ledger === 'done'
        ? null
        : `runner pid ${l.pid ?? '?'} gone without a report${ledger ? ` (run ledger ${ledger})` : ''}${reapedNode ? ` · ${reapedNode}` : ''}`;
      finishLaunch(db, l.runId, status, at, error);
      if (status === 'lost') events.push({ graphId: row.graphId, window, event: 'run-lost', detail: error! });
    }
  }
  if (status === 'done' && row.loopAgent) {
    const { readAgentTickResult } = require('../loop-agent/trigger-tick-receipt.js') as typeof import('../loop-agent/trigger-tick-receipt.js');
    const receipt = readAgentTickResult(deps.vars.stateRoot, row.graphId, l.runId, row.loopAgent);
    if (receipt !== 'ran') {
      deferAgentTick(db, row, window, attempt, deps, events, cause, receipt === 'locked' ? 'agent tick locked' : 'agent tick receipt unknown');
      return;
    }
    db.query('DELETE FROM tick_waits WHERE graph = ?').run(row.graphId);
  }
  if (status === 'done') {
    const checkAt = new Date(now.getTime() + row.goalDeadlineMin * 60_000).toISOString();
    if (!setFire(db, row.graphId, window, { status: 'dispatched', dispatched_at: at, check_at: checkAt, error: null }, at, { status: 'running', attempt })) return;
    events.push({ graphId: row.graphId, window, event: 'fired', cause, detail: `attempt ${attempt} run ${l.runId} (collected)` });
    return;
  }
  // The letter that says how to run it again goes first; the alarm about the same cause then finds it.
  await fail(db, row, window, attempt, `graph run ${status}${error ? `: ${error}` : ''}`, deps, events);
  await memoAlarm(db, row, deps, events, cause);
}

function isGuardianHostSchedule(row: TriggerRow): boolean {
  return row.supervisor === 'guardian' && row.goal.kind === 'file-mtime'
    && row.goal.path === `{stateRoot}/loops/host-schedule/${row.graphId}.stamp`;
}

async function fail(db: Database, row: TriggerRow, window: string, attempt: number, why: string, deps: TriggerTickDeps, events: TickEvent[],
  options: { final?: boolean } = {}): Promise<void> {
  const now = deps.now();
  const at = now.toISOString();
  // An event producer with its own recovery clock owns retries across registry restarts.
  const fire = db.query<{ event_input: string | null; run_id: string | null; dispatched_at: string | null; updated_at: string }, [string, string]>(
    'SELECT event_input, run_id, dispatched_at, updated_at FROM graph_trigger_fires WHERE graph_id=? AND window=?').get(row.graphId, window);
  const managed = fire?.event_input && JSON.parse(fire.event_input).recovery_key;
  // RAIL-REFUSED-NOT-RETRIED: 12-23 14:35 the rail refused a request nobody had decided, tried it again 15 min later, and installed the few
  // PRs that had an `auto` decision by then, six seconds before the vote on the whole build. The decision itself sends the next request.
  const refusal = row.condition?.refusedAs?.find(words => why.includes(words));
  if (refusal) {
    if (!setFire(db, row.graphId, window, { status: 'stale-skipped', next_retry_at: null, error: `refused, not tried again: ${why}` }, at, { status: 'running', attempt })) return;
    events.push({ graphId: row.graphId, window, event: 'refused', detail: why });
    debug.log('loops.trigger-registry', 'refused-not-retried', { graphId: row.graphId, window, attempt, why });
    return;
  }
  if (attempt < row.maxAttempts && !options.final && !managed) {
    const backoff = row.backoffSec[Math.min(attempt - 1, row.backoffSec.length - 1)] ?? 60;
    try {
      if (!writeFireGuarded(db, deps, row.graphId, window, { status: 'retry-wait', next_retry_at: new Date(now.getTime() + backoff * 1000).toISOString(), error: why }, at, { status: 'running', attempt })) return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      events.push({ graphId: row.graphId, window, event: 'retry-write-error', detail: msg });
      debug.log('loops.trigger-registry', 'retry-write-error', { graphId: row.graphId, window, attempt, why: msg }, { level: 'warn' });
      return;
    }
    events.push({ graphId: row.graphId, window, event: 'retry-scheduled', detail: `attempt ${attempt}/${row.maxAttempts} failed (${why}); retry in ${backoff}s` });
    debug.log('loops.trigger-registry', 'retry-scheduled', { graphId: row.graphId, window, attempt, why });
    return;
  }
  const known = letterForCause(db, row.graphId, why, window);
  try {
    if (!writeFireGuarded(db, deps, row.graphId, window, { status: 'exception', next_retry_at: null, error: why }, at, { status: 'running', attempt })) return;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    events.push({ graphId: row.graphId, window, event: 'retry-write-error', detail: msg });
    debug.log('loops.trigger-registry', 'retry-write-error', { graphId: row.graphId, window, attempt, why: msg }, { level: 'warn' });
    return;
  }
  const launchRow = fire?.run_id ? readLaunch(db, fire.run_id) : null;
  const runId = fire?.run_id ?? 'none';
  const runAt = launchRow?.startedAt ?? fire?.dispatched_at ?? fire?.updated_at ?? at;
  const streak = readTriggerExceptionStreak(db, row.graphId);
  const body = `[graph-trigger exception] ${row.graphId} window ${window} (${row.stage}) failed ${attempt}/${row.maxAttempts} attempts: ${why}. `
    + `Run: ${runId} at ${runAt}. `
    + `Consecutive exceptions: ${streak.count}, first recorded: ${streak.firstAt ?? 'unknown'}. `
    + `Goal: ${row.goal.kind} ${row.goal.path}. Re-run: eln loop trigger retry ${row.graphId} --window ${window}`
    + (row.supervisor ? `. Owner supervisor: loop:${row.supervisor}` : '');
  // COS-LOOP-V4 PR-3 (op-inbound-budget.yaml GRAPH-TRIGGER per_day 0 · exceptions loop-exception): a loop owned by OP (the default
  // trigger owner) sends its exception to the routing table's owner (TC — technical first response), never OP's box. Other owners as before.
  // Deployed host schedules declare guardian as supervisor and OP as owner.
  // Send their exception to the supervisor who maintains the host schedules.
  const hostSchedule = isGuardianHostSchedule(row);
  const mappedOwner = loadTriggerHealthPolicy().owners[row.graphId];
  let cardTo = mappedOwner ?? (hostSchedule ? 'GUARDIAN' : row.owner);
  if (!mappedOwner && !hostSchedule) {
    try {
      const b = await import('../kit/mail-door/op-inbound-budget.js');
      if (!b.opMailAllowed('GRAPH-TRIGGER', row.owner)) cardTo = b.exceptionOwner('GRAPH-TRIGGER', row.owner).to;
    } catch { /* keep the declared owner */ }
  }
  cardTo = cardTarget(row, cardTo);
  let card: string;
  try { card = known ?? await deps.postCard(cardTo, body); }
  catch (error) { card = `card-post-failed: ${error instanceof Error ? error.message : String(error)}`; }
  if (!known) keepLetter(db, row.graphId, card, cardTo, window, why);
  try { writeFireGuarded(db, deps, row.graphId, window, { card }, at, { status: 'exception', attempt }); } catch { /* card already posted */ }
  events.push({ graphId: row.graphId, window, event: 'exception', detail: `${why} → ${known ? 'same cause as' : 'card'} ${card} to ${cardTo}` });
  debug.log('loops.trigger-registry', 'exception', { graphId: row.graphId, window, attempt, why, card });
}

async function cutover(db: Database, row: TriggerRow, deps: Pick<TriggerTickDeps, 'now' | 'vars' | 'scheduleAction' | 'postCard'>, events: TickEvent[], reason?: string): Promise<boolean> {
  const at = deps.now().toISOString();
  try {
    // Legacy first: the trigger turns live only after the old path is off — no double fire, and while the
    // legacy path is still on, the graph is still shadow — no gap.
    if (row.legacy?.kind === 'schedule') await deps.scheduleAction('disable', row.legacy.id);
    else if (row.legacy?.kind === 'marker') {
      const path = expandTemplate(row.legacy.path, deps.vars, at);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ graphId: row.graphId, cutoverAt: at, shadowSuccesses: row.shadowSuccesses })}\n`);
    }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    events.push({ graphId: row.graphId, event: 'cutover-failed', detail: why });
    try { await deps.postCard(alarmSeat(row), `[graph-trigger cutover failed] ${row.graphId}: legacy ${JSON.stringify(row.legacy)} not disabled (${why}); trigger stays shadow, legacy keeps running.`); }
    catch { /* the event row above is the record */ }
    return false;
  }
  db.query(`UPDATE graph_trigger_registry SET stage = 'live', updated_at = ? WHERE graph_id = ? AND stage = 'shadow'`).run(at, row.graphId);
  events.push({ graphId: row.graphId, event: 'cutover', detail: `legacy ${JSON.stringify(row.legacy)} disabled ${reason ?? `after ${row.shadowSuccesses} shadow successes`}` });
  debug.log('loops.trigger-registry', 'cutover', { graphId: row.graphId, legacy: row.legacy, reason });
  return true;
}

/** Effective shadow-success threshold: the global config override wins over the declaration. */
export function effectiveCutoverAfter(row: Pick<TriggerRow, 'cutoverAfter'>, override?: TriggerTickDeps['cutoverAfterOverride']): number {
  const value = typeof override === 'function' ? override() : override;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : row.cutoverAfter;
}

/**
 * Manual promote shadow → live without waiting for goal-verified shadow fires. Same order as the automatic
 * cutover — legacy disabled (marker written / schedule off) first, stage live second — so no gap and no double.
 * A trigger without a legacy path is set live directly; an already-live trigger is a no-op.
 */
export async function promoteTrigger(db: Database, graphId: string, deps: Pick<TriggerTickDeps, 'now' | 'vars' | 'scheduleAction' | 'postCard'>,
  reason?: string): Promise<{ row: TriggerRow; events: TickEvent[] }> {
  const raw = db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as Record<string, unknown> | null;
  if (!raw) throw new Error(`trigger not registered: ${graphId}`);
  const row = rowFrom(raw, db);
  const events: TickEvent[] = [];
  if (row.stage === 'retired') throw new Error(`trigger ${graphId} is retired`);
  if (row.stage !== 'live') {
    const why = `by manual promote${reason ? `: ${reason}` : ''}`;
    if (row.legacy) {
      if (!await cutover(db, row, deps, events, why)) throw new Error(`promote ${graphId} failed: ${events.at(-1)?.detail ?? 'legacy not disabled'}; trigger stays shadow`);
    } else {
      db.query(`UPDATE graph_trigger_registry SET stage = 'live', updated_at = ? WHERE graph_id = ? AND stage = 'shadow'`).run(deps.now().toISOString(), graphId);
      events.push({ graphId, event: 'cutover', detail: `no legacy path; live ${why}` });
    }
  }
  return { row: rowFrom(db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as Record<string, unknown>, db), events };
}

/**
 * Roll a live trigger back to shadow: re-enable the legacy path first, then reset the shadow count. At threshold 0
 * the count restarts at -1, so a demoted trigger earns one goal-verified shadow window before it cuts over again
 * (otherwise the next tick's step 0 would undo the rollback at once) — it still returns to live by itself.
 */
/**
 * HOST-SCHEDULE-APPLY rollback: retire ONE trigger (stage `retired` — never ticked again). For declarations with no legacy
 * path to roll back to (moved crontab lines: the crontab backup is their legacy). Idempotent; unknown id throws.
 */
export function retireTrigger(db: Database, graphId: string, now: Date = new Date()): { graphId: string; was: TriggerStage; stage: 'retired' } {
  const raw = db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as { stage: TriggerStage } | null;
  if (!raw) throw new Error(`trigger not registered: ${graphId}`);
  db.query("UPDATE graph_trigger_registry SET stage = 'retired', updated_at = ? WHERE graph_id = ?").run(now.toISOString(), graphId);
  debug.log('loops.trigger-registry', 'retired', { graphId, was: raw.stage });
  return { graphId, was: raw.stage, stage: 'retired' };
}

export async function rollbackTrigger(db: Database, graphId: string,
  deps: Pick<TriggerTickDeps, 'scheduleAction' | 'vars' | 'now' | 'cutoverAfterOverride'>): Promise<TriggerRow> {
  const raw = db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as Record<string, unknown> | null;
  if (!raw) throw new Error(`trigger not registered: ${graphId}`);
  const row = rowFrom(raw, db);
  if (!row.legacy) throw new Error(`trigger ${graphId} has no legacy path to roll back to`);
  if (row.legacy.kind === 'schedule') await deps.scheduleAction('enable', row.legacy.id);
  else {
    const path = expandTemplate(row.legacy.path, deps.vars, deps.now().toISOString());
    if (existsSync(path)) (await import('node:fs')).rmSync(path);
  }
  const restart = effectiveCutoverAfter(row, deps.cutoverAfterOverride) === 0 ? -1 : 0;
  db.query(`UPDATE graph_trigger_registry SET stage = 'shadow', shadow_successes = ?, updated_at = ? WHERE graph_id = ?`).run(restart, deps.now().toISOString(), graphId);
  return rowFrom(db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as Record<string, unknown>, db);
}

/** Re-arm one exception window for a manual retry (attempt counter restarts). */
export function retryWindow(db: Database, graphId: string, window: string, now = new Date()): boolean {
  return db.query(`UPDATE graph_trigger_fires SET status = 'retry-wait', attempt = 0, next_retry_at = ?, card = NULL, updated_at = ?
    WHERE graph_id = ? AND window = ? AND status = 'exception'`).run(now.toISOString(), now.toISOString(), graphId, window).changes === 1;
}

/** Ask the registry to run one live trigger on its next tick (SUPERVISOR-AUDITOR-LOOP «re-fire via the registry»): one
 *  `retry-wait` row due now in this minute's window — the registry's own tick claims it, dispatches attempt 1 and owns the goal
 *  check · retries · exception card from there (one door for every waker · no CLI spawn). Deduped per minute window (the
 *  primary key); a retired or unknown trigger is refused. Returns the window, or null when nothing was queued. */
export function requestFire(db: Database, graphId: string, now = new Date(), reason = 'requested'): { window: string } | null {
  const row = db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as { stage: string } | null;
  if (!row || row.stage === 'retired') return null;
  const window = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
  const at = now.toISOString();
  const queued = db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, next_retry_at, updated_at, reason)
    VALUES (?, ?, ?, 'retry-wait', 0, ?, ?, ?)
    ON CONFLICT(graph_id, window) DO UPDATE SET status = 'retry-wait', next_retry_at = excluded.next_retry_at,
      reason = excluded.reason, updated_at = excluded.updated_at WHERE graph_trigger_fires.status = 'memo-skipped'`).run(graphId, window, row.stage, at, at, reason.slice(0, 300)).changes === 1;
  if (queued) debug.log('loops.trigger-registry', 'request-fire', { graphId, window, reason: reason.slice(0, 120) });
  return queued ? { window } : null;
}

/** Default liveness: the run ledger the trigger's runGraph writes (graph-runs/<graph>/<run>.json under stateRoot) ⊕ the runner
 *  PID with its recorded start time (a reused PID is not «alive»). No ledger, an unreadable one, a non-running status or an
 *  unverifiable PID all read «not alive» — a dead run must never hold the trigger shut. */
async function ledgerRunLiveness(stateRoot: string, graphId: string, runId: string): Promise<RunLiveness> {
  const { readGraphRun, graphRunAlive } = await import('../graph-runner/runner.js');
  let state;
  try { state = readGraphRun(graphId, runId, stateRoot); }
  catch (error) { return { alive: false, startedAt: null, why: `no readable run ledger (${error instanceof Error ? error.message : String(error)})` }; }
  const startedAt = state.startedAt ?? null;
  if (state.status !== 'running') return { alive: false, startedAt, why: `ledger status ${state.status}` };
  const pidAlive = graphRunAlive(state);
  return pidAlive === true ? { alive: true, startedAt, why: `pid ${state.pid} alive` }
    : { alive: false, startedAt, why: `pid ${state.pid ?? '?'} ${pidAlive === 'unknown' ? 'not recorded' : 'gone'}` };
}

const ageText = (ms: number): string => (ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h${Math.floor((ms % 3_600_000) / 60_000)}m` : `${Math.floor(ms / 60_000)}m`);

/**
 * TRIGGER-SINGLE-FLIGHT (11-30 착지 정지 둘째 바퀴: a 2-min condition tick fired the same land graph while the previous tick
 * was still running → 7 concurrent ticks). Before starting a new run of a graph, look at its open `running` fires: a run whose
 * ledger says running AND whose runner PID is alive holds the graph — return a `skipped-in-flight` event and start nothing.
 * The hold is bounded: past 2 × goal_deadline_min (the trigger's declared run deadline) a live-looking run counts as stale —
 * the new run goes ahead with one `stale-in-flight` event. Every decision is one logs line (loops.trigger-registry).
 */
/** True while `runId` is alive (ledger running ⊕ pid verified) and younger than 2 × goal_deadline_min. */
async function runStillHolds(row: TriggerRow, runId: string, fallbackAt: string, deps: TriggerTickDeps): Promise<boolean> {
  const live = await (deps.runLiveness ?? ((g: string, r: string) => ledgerRunLiveness(deps.vars.stateRoot, g, r)))(row.graphId, runId);
  if (!live.alive) return false;
  const started = Date.parse(live.startedAt ?? fallbackAt);
  return !Number.isFinite(started) || deps.now().getTime() - started <= (live.capMs ?? row.goalDeadlineMin * 2 * 60_000);
}

type OpenRun = { window: string; run_id: string; updated_at: string };
/** Synchronous pre-check: the open `running` fires of this graph that carry a run id. Empty (the common case) means no await at
 *  all before the claim — a tick stays synchronous up to runGraph, so concurrent ticks keep their claim order. */
function openRuns(db: Database, graphId: string, window?: string): OpenRun[] {
  return db.query(`SELECT window, run_id, updated_at FROM graph_trigger_fires WHERE graph_id = ? AND status = 'running' AND run_id IS NOT NULL`
    + (window ? ' AND window != ?' : '')).all(...(window ? [graphId, window] : [graphId])) as OpenRun[];
}

async function inFlightHold(open: OpenRun[], row: TriggerRow, deps: TriggerTickDeps, events: TickEvent[], window?: string): Promise<boolean> {
  const liveness = deps.runLiveness ?? ((graphId: string, runId: string) => ledgerRunLiveness(deps.vars.stateRoot, graphId, runId));
  const nowMs = deps.now().getTime();
  for (const fire of open) {
    const live = await liveness(row.graphId, fire.run_id);
    if (!live.alive) continue;
    const capMs = live.capMs ?? row.goalDeadlineMin * 2 * 60_000;
    const started = Date.parse(live.startedAt ?? fire.updated_at);
    const ageMs = Number.isFinite(started) ? Math.max(0, nowMs - started) : 0;
    if (ageMs > capMs) {
      const detail = `stale: in-flight ${fire.run_id} ${ageText(ageMs)} > ${ageText(capMs)} (2 × goal_deadline ${row.goalDeadlineMin}m) — new run allowed`;
      events.push({ graphId: row.graphId, window: fire.window, event: 'stale-in-flight', detail });
      debug.log('loops.trigger-registry', 'stale-in-flight', { graphId: row.graphId, runId: fire.run_id, ageMin: Math.floor(ageMs / 60_000), capMin: capMs / 60_000, why: live.why }, { level: 'warn' });
      continue;
    }
    const detail = deps.tickLimit ? occupiedTick(deps, row.graphId) : `skipped: in-flight ${fire.run_id} ${ageText(ageMs)}`;
    events.push({ graphId: row.graphId, ...(window ? { window } : {}), event: deps.tickLimit && detail !== previousTick ? 'deferred' : 'skipped-in-flight', detail });
    debug.log('loops.trigger-registry', 'skipped-in-flight', { graphId: row.graphId, runId: fire.run_id, ageMin: Math.floor(ageMs / 60_000), why: live.why });
    return true;
  }
  return false;
}

interface ConditionState { fired_key: string | null; last_fire_at: string | null; max_wait_done: string | null; pred_memo: string | null; last_eval_at: string | null; last_met: number | null; fire_window: string | null }

/**
 * Claim a condition fire and insert its fire row in one transaction. The CAS on the state row still lets only one of
 * two concurrent ticks win. Committing `last_fire_at` before the fire row existed left a claim with no run: a crash in
 * that gap, then a restart, hit `if (cond.maxWaitAt && state.last_fire_at) return` and never fired again.
 * `fire.updatedAt` is the real creation instant of the fire row (distinct from `next.at`, which may be a past
 * `maxWaitAt` deadline) so a concurrent tick during late recovery does not mistake the fresh `running` row for stale.
 */
function claimConditionFire(db: Database, graphId: string, prev: ConditionState, next: { key: string; at: string },
  fire: { window: string; stage: string; updatedAt: string; reason: string; cause: string; eventInput: string | null }): boolean {
  return db.transaction(() => {
    const claimed = db.query(`UPDATE graph_trigger_conditions SET fired_key = ?, last_fire_at = ?, fire_window = ? WHERE graph_id = ?
      AND fired_key IS ? AND last_fire_at IS ?`).run(next.key, next.at, fire.window, graphId, prev.fired_key, prev.last_fire_at).changes === 1;
    if (!claimed) return false;
    const inserted = db.query(`INSERT OR IGNORE INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, reason, cause, event_input)
      VALUES (?, ?, ?, 'running', 1, ?, ?, ?, ?)`).run(graphId, fire.window, fire.stage, fire.updatedAt, fire.reason, fire.cause, fire.eventInput).changes === 1;
    // INSERT OR IGNORE does not raise, so a window that already fired would commit the claim alone. Aborting here
    // rolls the claim back with it; the caller then re-reads and un-claims only a claim that won the race afterwards.
    if (!inserted) throw new Error('condition fire window already taken');
    return true;
  }).immediate();
}

/** The absolute deadline, or the relative one measured from the last fire (else registration). */
function deadlineOf(cond: ConditionDecl, state: ConditionState, row: TriggerRow): string | null {
  if (cond.maxWaitAt) return cond.maxWaitAt;
  if (cond.maxWaitMin === undefined) return null;
  const base = state.last_fire_at ?? row.registeredAt;
  return new Date(Date.parse(base) + cond.maxWaitMin * 60_000).toISOString();
}

/**
 * A claim that committed without its fire row (a process that stopped on the old non-atomic path) is not a fire.
 * Drop it so the edge is pending again. Identify the claim's own fire (by `fire_window` when recorded, else a fire
 * row at or after `last_fire_at`'s minute bucket) rather than any historical fire of the graph, so a graph with prior
 * fire history still recovers a later orphan claim while an already-advanced phase is never run twice.
 */
function releaseOrphanConditionClaim(db: Database, graphId: string, state: ConditionState): boolean {
  if (!state.last_fire_at) return false;
  if (state.fire_window) {
    if (db.query('SELECT 1 FROM graph_trigger_fires WHERE graph_id = ? AND window = ? LIMIT 1').get(graphId, state.fire_window)) return false;
  } else {
    const fireMs = Date.parse(state.last_fire_at);
    if (!Number.isFinite(fireMs)) return false;
    const minWindow = new Date(Math.floor(fireMs / 60_000) * 60_000).toISOString();
    if (db.query('SELECT 1 FROM graph_trigger_fires WHERE graph_id = ? AND window >= ? LIMIT 1').get(graphId, minWindow)) return false;
  }
  return db.query(`UPDATE graph_trigger_conditions SET fired_key = NULL, last_fire_at = NULL, fire_window = NULL
    WHERE graph_id = ? AND fired_key IS ? AND last_fire_at IS ?`).run(graphId, state.fired_key, state.last_fire_at).changes === 1;
}

/** Before the due retries of this tick, so a retry a newer request covers never runs ahead of it, whether another run is on or not. */
async function stepAside(db: Database, row: TriggerRow, deps: TriggerTickDeps, events: TickEvent[]): Promise<void> {
  const cond = row.condition;
  if (!cond?.coalescePending || !db.query("SELECT 1 FROM graph_trigger_fires WHERE graph_id = ? AND status = 'retry-wait'").get(row.graphId)) return;
  const state = db.query('SELECT fired_key, last_fire_at FROM graph_trigger_conditions WHERE graph_id = ?').get(row.graphId) as { fired_key: string | null; last_fire_at: string | null } | null;
  let pending: { key: string; fields: Record<string, unknown> } | undefined;
  try {
    // A look only: the condition step below still owns this request, its cooldown and its memo.
    const seen = deps.probes && await evaluatePredicate(cond.predicate, deps.probes, { expand: s => expandTemplate(s, deps.vars, deps.now().toISOString(), row.timeZone),
      sinceIso: state?.last_fire_at ?? row.registeredAt, memo: {} });
    if (seen && seen.eventInput && !state?.fired_key?.split('&').includes(seen.eventInput.key)) pending = seen.eventInput;
  } catch (error) { debug.log('loops.trigger-registry', 'step-aside-unread', { graphId: row.graphId, why: String(error) }, { level: 'warn' }); }
  for (const window of coveredRetriesStepAside(db, row.graphId, cond, deps.now().toISOString(), pending)) {
    events.push({ graphId: row.graphId, window, event: 'stale-skipped', detail: 'a newer request covers this retry' });
    debug.log('loops.trigger-registry', 'retry-stepped-aside', { graphId: row.graphId, window, pending: pending?.key ?? null });
  }
}

function folderPredicates(predicate: Predicate): Array<Extract<Predicate, { kind: 'folder-changed' }>> {
  if (predicate.kind === 'folder-changed') return [predicate];
  if (predicate.kind === 'all' || predicate.kind === 'any') return predicate.of.flatMap(folderPredicates);
  if (predicate.kind === 'not') return folderPredicates(predicate.of);
  return [];
}

const NO_ANSWER = 'noAnswer';
/**
 * A pass that failed or was cut says so where its answer would stand. 12-28: 27 of 29 passes of `idle-with-work-wake` were cut and
 * the row went on showing the «no idle seat» of the last one that finished. Returns how many in a row.
 */
export function recordNoAnswer(db: Database, graphId: string, why: string, at: string): number {
  const row = db.query('SELECT last_evidence, pred_memo FROM graph_trigger_conditions WHERE graph_id = ?').get(graphId) as { last_evidence: string | null; pred_memo: string | null } | null;
  let memo: Record<string, unknown> = {};
  try { const m = JSON.parse(row?.pred_memo ?? '{}') as unknown; if (m && typeof m === 'object' && !Array.isArray(m)) memo = m as Record<string, unknown>; } catch { /* a broken memo starts afresh */ }
  const prior = memo[NO_ANSWER] as { n: number; since: string; before: string | null } | undefined;
  const now = { n: (prior?.n ?? 0) + 1, since: prior?.since ?? at, before: prior ? prior.before : row?.last_evidence ?? null };
  memo[NO_ANSWER] = now;
  const evidence = `no answer, ${now.n} in a row since ${now.since}: ${why}${now.before ? ` · the last answer was: ${now.before}` : ''}`;
  db.query(`INSERT INTO graph_trigger_conditions (graph_id, last_evidence, pred_memo) VALUES (?, ?, ?)
    ON CONFLICT(graph_id) DO UPDATE SET last_evidence = excluded.last_evidence, pred_memo = excluded.pred_memo`).run(graphId, evidence, JSON.stringify(memo));
  return now.n;
}

/** What each condition row last answered, or why it did not (`eln loop trigger list`). */
export function conditionAnswers(db: Database): Map<string, string> {
  return new Map((db.query('SELECT graph_id, last_evidence FROM graph_trigger_conditions WHERE last_evidence IS NOT NULL').all() as { graph_id: string; last_evidence: string }[])
    .map(r => [r.graph_id, r.last_evidence]));
}

/**
 * Condition trigger step: evaluate the predicate; fire on a new key (edge + dedupe) outside the cooldown; on a positive
 * NO-GO card the owner once per key; when the fallback clock passes with the predicate false, fire once or card once.
 */
async function conditionStep(db: Database, row: TriggerRow, cond: ConditionDecl, deps: TriggerTickDeps, events: TickEvent[]): Promise<void> {
  const now = deps.now();
  const at = now.toISOString();
  db.query('INSERT OR IGNORE INTO graph_trigger_conditions (graph_id) VALUES (?)').run(row.graphId);
  const state = { ...db.query('SELECT fired_key, last_fire_at, max_wait_done, pred_memo, last_eval_at, last_met, fire_window FROM graph_trigger_conditions WHERE graph_id = ?').get(row.graphId) as ConditionState };
  if (cond.edgeRecheckMin !== undefined) {
    if (state.last_eval_at && now.getTime() - Date.parse(state.last_eval_at) < cond.edgeRecheckMin * 60_000) return;
    // Reserve this evaluation before awaiting probes; simultaneous ticks cannot evaluate or fire it twice.
    if (!db.query('UPDATE graph_trigger_conditions SET last_eval_at = ? WHERE graph_id = ? AND last_eval_at IS ?').run(at, row.graphId, state.last_eval_at).changes) return;
  }
  if (!deps.probes) throw new Error(`condition trigger ${row.graphId} needs condition probes`);
  // A broken memo is a fresh start (a streak re-counts), never a stuck trigger.
  const memo = (() => { try { const m = JSON.parse(state.pred_memo ?? '{}') as unknown; return m && typeof m === 'object' && !Array.isArray(m) ? m as Record<string, unknown> : {}; } catch { return {}; } })();
  let result: Awaited<ReturnType<typeof evaluatePredicate>> | null;
  try {
    result = await evaluatePredicate(cond.predicate, deps.probes, { expand: s => expandTemplate(s, deps.vars, at, row.timeZone), sinceIso: state.last_fire_at ?? row.registeredAt, memo });
  } catch (error) {
    // A probe that cannot measure is not «false»: record it loudly; the fallback clock still runs below.
    const why = error instanceof Error ? error.message : String(error);
    events.push({ graphId: row.graphId, event: 'condition-error', detail: why });
    debug.log('loops.trigger-registry', 'condition-error', { graphId: row.graphId, why });
    recordNoAnswer(db, row.graphId, why, at);
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      for (const predicate of folderPredicates(cond.predicate)) {
        const folder = expandTemplate(predicate.path, deps.vars, at, row.timeZone);
        if (!existsSync(folder)) {
          try {
            await incident(db, `folder-unavailable:${JSON.stringify([row.graphId, folder])}`, `Folder unavailable: ${folder}. Watching will resume when it returns.`,
              (_seat, body) => safeCard(deps, alarmSeat(row, deps.outcomeCc), body));
          } catch (cardError) {
            debug.log('loops.trigger-registry', 'folder-unavailable-card-error', { graphId: row.graphId, why: String(cardError) });
          }
        }
      }
    }
    result = null;
  }
  for (const predicate of folderPredicates(cond.predicate)) {
    const folder = expandTemplate(predicate.path, deps.vars, at, row.timeZone);
    if (existsSync(folder)) await incident(db, `folder-unavailable:${JSON.stringify([row.graphId, folder])}`, null, deps.postCard);
  }
  if (result) delete memo[NO_ANSWER];
  // An actual fire advances the event scan past earlier requests; their drop markers can then be forgotten.
  if (row.file === 'graphs/ops/rail.yaml' && state.last_fire_at && Array.isArray(memo.railAnswered)) {
    const ledger = triggerEventLedgerPath(deps.vars.stateRoot);
    try {
      const live = new Set(deps.probes.readLines(ledger).flatMap(line => {
        try { const r = JSON.parse(line); return r.topic === 'rail.now' && typeof r.id === 'string' && Date.parse(r.at) > Date.parse(state.last_fire_at!) ? [r.id] : []; }
        catch { return []; }
      }));
      memo.railAnswered = memo.railAnswered.filter(id => typeof id === 'string' && live.has(id));
    } catch { /* retain markers if the source is unavailable */ }
  }
  // TRIGGER-ABSENT-BOUNDARY: a source unreadable for unknown_alarm_after evaluations → one card per alarm key (never a fire).
  if (result?.alarm && memo['alarm'] !== result.alarm.key) {
    memo['alarm'] = result.alarm.key;
    const card = await safeCard(deps, alarmSeat(row, deps.outcomeCc), `[graph-trigger unknown] ${row.graphId}: ${result.alarm.text}. Not firing — an unreadable source is not an absence.`);
    events.push({ graphId: row.graphId, event: 'unknown-alarm', detail: `card ${card}: ${result.alarm.text}` });
  }
  if (result) {
    if (row.file === 'graphs/ops/rail.yaml') {
      // A concurrent evaluator must not overwrite a consumed edge with its older memo snapshot.
      const updated = db.query('UPDATE graph_trigger_conditions SET last_eval_at = ?, last_met = ?, last_evidence = ?, pred_memo = ? WHERE graph_id = ? AND pred_memo IS ? AND fired_key IS ? AND last_fire_at IS ?')
        .run(at, result.met ? 1 : 0, result.evidence, JSON.stringify(memo), row.graphId, state.pred_memo, state.fired_key, state.last_fire_at).changes;
      if (!updated) return;
    } else db.query('UPDATE graph_trigger_conditions SET last_eval_at = ?, last_met = ?, last_evidence = ?, pred_memo = ? WHERE graph_id = ?').run(at, result.met ? 1 : 0, result.evidence, JSON.stringify(memo), row.graphId);
  }
  // A checked-but-unchanged or refused run must not consume an install cooldown.
  // Only explicitly forwarded event inputs can skip a file cooldown. The graph
  // still validates the request and runs under its normal lock.
  const exempt = cond.cooldownExemptInput && result?.eventInput?.fields[cond.cooldownExemptInput];
  if (cond.cooldownFile && !exempt) {
    const path = expandTemplate(cond.cooldownFile, deps.vars, at, row.timeZone);
    const stamp = statSync(path, { throwIfNoEntry: false });
    let cooldownMin = cond.cooldownMin;
    if (row.file === 'graphs/ops/rail.yaml') {
      const doc = parseYaml(readFileSync(join(repoRoot(), 'graphs/policies/rail-cooldown.yaml'), 'utf8'));
      const policy = withOpsValues('rail-cooldown.yaml', doc, { stateRoot: deps.vars.stateRoot, now }) as { cooldown_min?: unknown };
      if (typeof policy.cooldown_min !== 'number' || !Number.isInteger(policy.cooldown_min) || policy.cooldown_min < 0) throw new Error('Invalid rail cooldown policy');
      cooldownMin = policy.cooldown_min;
    }
    if (stamp && +now - stamp.mtimeMs < cooldownMin * 60_000) {
      const releaseAt = new Date(stamp.mtimeMs + cooldownMin * 60_000).toISOString();
      events.push({ graphId: row.graphId, event: 'cooldown-held', detail: `Cooldown until ${releaseAt} (${path})` });
      return;
    }
  }
  // An absolute phase clock treats last_fire_at as «already advanced». A claim with no fire row never advanced —
  // release it before the edge and the fallback clock, or a restart returns forever from that guard.
  if (cond.maxWaitAt && releaseOrphanConditionClaim(db, row.graphId, state)) {
    state.last_fire_at = null;
    state.fired_key = null;
    state.fire_window = null;
  }
  const sinceFire = !cond.cooldownFile && state.last_fire_at ? now.getTime() - Date.parse(state.last_fire_at) : Infinity;
  const fire = async (key: string, reason: string, cause: FireCause) => {
    const window = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
    const open = openRuns(db, row.graphId);
    if (open.length && await inFlightHold(open, row, deps, events)) {
      // Keep the edge pending (not consumed): the next tick after the run ends fires it once — coalesced, never lost.
      db.query('UPDATE graph_trigger_conditions SET last_met = ?, max_wait_done = ? WHERE graph_id = ?').run(state.last_met, state.max_wait_done, row.graphId);
      return;
    }
    if (row.file === 'graphs/ops/rail.yaml' && cond.coalescePending && cause === 'predicate' && result?.eventInput) {
      const request = result.eventInput;
      const { answeredRailRequest } = require('./rail-answered-request.js') as typeof import('./rail-answered-request.js');
      const answer = answeredRailRequest(deps.vars.stateRoot, request, now, deps.railInstallLag);
      if (answer && request.id) {
        // The memo is the trigger's existing edge memory. CAS prevents concurrent ticks from consuming twice.
        // Keep last_fire_at untouched: other requests and the regular clock must not be swallowed.
        const consumed = Array.isArray(memo.railAnswered) ? memo.railAnswered.filter((x): x is string => typeof x === 'string') : [];
        const nextMemo = JSON.stringify({ ...memo, railAnswered: [...new Set([...consumed, request.id])] });
        const currentMemo = JSON.stringify(memo);
        const changed = db.query('UPDATE graph_trigger_conditions SET pred_memo = ?, fired_key = ? WHERE graph_id = ? AND pred_memo = ? AND fired_key IS ? AND last_fire_at IS ?')
          .run(nextMemo, key, row.graphId, currentMemo, state.fired_key, state.last_fire_at).changes;
        if (changed) events.push({ graphId: row.graphId, event: 'answered-dropped', detail: `request ${request.id} at ${request.at}; install ${answer.install}; ${answer.why}` });
        return;
      }
    }
    try {
      if (row.graphId === (loadWaitGraph ??= landingPolicy().load_wait_graph)) {
        const { railLoadWait, noLoadWait } = require('./rail-landing.js') as typeof import('./rail-landing.js');
        if (railLoadWait(db, deps.vars.stateRoot, `${row.graphId}:${key}`, now, result?.urgentBehind ? 'urgent' : noLoadWait(deps.vars.stateRoot, result?.eventInput?.fields, +now), deps.railLoad5)) {
          events.push({ graphId: row.graphId, event: 'load-held', detail: 'rail request remains pending' });
          return;
        }
      }
    } catch (error) {
      // A value or a ledger that cannot be read or written holds no install.
      const why = error instanceof Error ? error.message : String(error);
      events.push({ graphId: row.graphId, event: 'load-wait-failed', detail: why });
      debug.log('loops.trigger-registry', 'load-wait-failed', { graphId: row.graphId, why });
    }
    // Fold a burst of equivalent requests into the one queued retry, preserving its attempt and deadline.
    if (cond.coalescePending && result?.eventInput && cause === 'predicate') {
      const queued = db.query(`SELECT event_input FROM graph_trigger_fires WHERE graph_id = ? AND status = 'retry-wait'
        ORDER BY window DESC LIMIT 1`).get(row.graphId) as { event_input: string | null } | null;
      if (queued?.event_input === JSON.stringify(result.eventInput.fields)) {
        db.query('UPDATE graph_trigger_conditions SET fired_key = ? WHERE graph_id = ? AND fired_key IS ?').run(key, row.graphId, state.fired_key);
        events.push({ graphId: row.graphId, event: 'deduped', detail: 'equivalent retry pending' });
        return;
      }
    }
    // Snapshot the matching event for retries. A clock edge must never reuse an old target.
    const event = cause === 'predicate' ? result?.eventInput : undefined;
    const eventInput = event && !state.fired_key?.split('&').includes(event.key) ? JSON.stringify(event.fields) : null;
    // The claim and the fire row commit together. A crash before this returns leaves the previous state, so a restart
    // evaluates the edge again instead of keeping a claim that never ran.
    // An absolute phase clock anchors the claim at its deadline, not the tick time. The deadline is already past on
    // the tick that recovers a claim left without a fire row; stamping `now` there would leave the same deadline due
    // again and advance the phase twice.
    const claimedAt = cond.maxWaitAt && cause === 'max-wait' ? deadlineOf(cond, state, row) ?? at : at;
    let claimed = false;
    try {
      claimed = claimConditionFire(db, row.graphId, state, { key, at: claimedAt },
        { window, stage: row.stage, updatedAt: at, reason, cause, eventInput });
    } catch (error) {
      // A window already fired aborts the claim transaction, so the claim rolls back with the ignored insert.
      if (!(error instanceof Error) || !error.message.startsWith('condition fire window already taken')) throw error;
    }
    if (!claimed) { events.push({ graphId: row.graphId, window, event: 'deduped', detail: 'another tick claimed this edge' }); return; }
    if (result?.urgentBehind) { // this fire counts as the answer to every earlier request, and the urgent one asked for something else: it asks again
      const { id, at: askedAt, topic, ...fields } = result.urgentBehind as Record<string, string>;
      try { appendTriggerEvent(triggerEventLedgerPath(deps.vars.stateRoot), topic!, fields, new Date(+now + 1), `${id ?? askedAt}-again`); }
      catch (error) { events.push({ graphId: row.graphId, window, event: 'urgent-lost', detail: `${id ?? askedAt}: ${error instanceof Error ? error.message : String(error)}` }); }
    }
    const unclaim = () => db.query(`UPDATE graph_trigger_conditions SET fired_key = ?, last_fire_at = ?, max_wait_done = ?, fire_window = ?
      WHERE graph_id = ? AND fired_key = ? AND last_fire_at = ?`)
      .run(state.fired_key, state.last_fire_at, state.max_wait_done, state.fire_window, row.graphId, key, claimedAt);
    // A window that already fired aborts the claim above, so this row is the one just inserted. Dispatch it; a memo
    // skip releases the claim so the edge stays pending instead of being consumed with no run.
    await dispatch(db, row, window, 1, deps, events, false, unclaim);
  };
  if (result?.blocked) {
    const key = `blocked:${result.key}`;
    if (state.max_wait_done !== key) {
      db.query('UPDATE graph_trigger_conditions SET max_wait_done = ? WHERE graph_id = ?').run(key, row.graphId);
      const card = await safeCard(deps, alarmSeat(row, deps.outcomeCc), `[graph-trigger NO-GO] ${row.graphId}: ${result.blocked}. Not advancing. Evidence: ${result.evidence}`);
      events.push({ graphId: row.graphId, event: 'max-wait-card', detail: `NO-GO → card ${card}: ${result.blocked}` });
    }
    return;
  }
  // EDGE-KEY-FIRE: dedupe on the resolved edge (branch) key, never a synthetic `edge:<now>` — a synthetic key looks new every
  // recheck, and the last_met-only gate swallowed the branch change of a compound multi-edge trigger (reserve → publish →
  // restore never re-fired). A key change while continuously met IS a new edge (RELEASE-TRAFFIC-HOST-LIVENESS).
  if (result?.met && (result.key !== state.fired_key || (cond.edgeRecheckMin !== undefined && state.last_met !== 1))) {
    if (sinceFire < cond.cooldownMin * 60_000) {
      // Keep the edge pending until cooldown ends rather than consuming it as already met.
      if (cond.edgeRecheckMin !== undefined) db.query('UPDATE graph_trigger_conditions SET last_met = ? WHERE graph_id = ?').run(state.last_met, row.graphId);
      events.push({ graphId: row.graphId, event: 'cooldown-held', detail: `${result.key} within ${cond.cooldownMin}m cooldown` }); return;
    }
    if (cond.expiresAt && deps.now().getTime() >= Date.parse(cond.expiresAt)) return;
    await fire(result.key, `condition: ${result.evidence}`, 'predicate');
    return;
  }
  // Fallback clock. An absolute phase clock (maxWaitAt) only matters until the phase has advanced once.
  if (cond.maxWaitAt && state.last_fire_at) return;
  const deadline = deadlineOf(cond, state, row);
  if (!deadline || now.getTime() < Date.parse(deadline)) return;
  const waitKey = `max-wait@${deadline}`;
  const evidence = result?.evidence ?? 'predicate could not be measured';
  // LA-B1 (sim #40379): a max-wait fire on an unchanged, already-met state keeps that state key as the fired edge —
  // writing the wait key there made the same state look «new» and re-fire one cooldown later ([1,11,13,23,25] min).
  if (cond.onMaxWait === 'fire') { await fire(result?.met ? result.key : waitKey, `max-wait: ${evidence}`, 'max-wait'); return; }
  // Only cards need a deadline marker. A fire claims last_fire_at by CAS above. Marking it
  // before that claim can strand a quiet agent across restart with no run and no new deadline.
  if (state.max_wait_done === waitKey) return;
  db.query('UPDATE graph_trigger_conditions SET max_wait_done = ? WHERE graph_id = ? AND max_wait_done IS ?').run(waitKey, row.graphId, state.max_wait_done);
  const card = await safeCard(deps, alarmSeat(row, deps.outcomeCc), `[graph-trigger max-wait] ${row.graphId}: condition not met by ${deadline} — not running it. Evidence: ${evidence}`);
  events.push({ graphId: row.graphId, event: 'max-wait-card', detail: `card ${card}: ${evidence}` });
}

/** OP-SENDERS-REROUTE follow-up (12-09): every per-row alarm card (memo «same failure across N launches», unknown, NO-GO, max-wait,
 * cutover) used the raw owner — an OP-owned row (the ~125 moved crontab lines) still paged OP's unread box. Same rule as
 * outcomeStep: a moved host schedule pages its guardian supervisor, any other OP-owned row the OP organ's intake (COS). */
export function alarmSeat(row: Pick<TriggerDecl, 'graphId' | 'owner' | 'supervisor' | 'goal'>, outcomeCc?: string): string {
  if (row.owner.toUpperCase() !== 'OP') return cardTarget(row, row.owner);
  const hostSchedule = row.supervisor === 'guardian' && row.goal.kind === 'file-mtime'
    && row.goal.path === `{stateRoot}/loops/host-schedule/${row.graphId}.stamp`;
  return cardTarget(row, hostSchedule ? 'GUARDIAN' : (outcomeCc ?? 'COS').toUpperCase());
}

async function safeCard(deps: TriggerTickDeps, owner: string, body: string): Promise<string> {
  try { return await deps.postCard(owner, body); }
  catch (error) { return `card-post-failed: ${error instanceof Error ? error.message : String(error)}`; }
}

/** The subject of the one registry-level fence event per tick — not a graph: the fence covers every hq-scoped row at once. */
const HQ_FENCE_EVENT_SUBJECT = 'hq-scope';

/** HOST-SCHEDULE-INTERNAL: ask the HQ gate once (only when an hq-scoped row is in this tick). Fails closed on a throw. */
async function hqShareAllowed(rows: readonly TriggerRow[], deps: TriggerTickDeps, events: TickEvent[]): Promise<boolean> {
  const hq = rows.filter(row => triggerScope(row) === 'hq');
  if (!deps.hqGate || !hq.length) return true;
  let gate: HqTickGate;
  try { gate = await deps.hqGate(); }
  catch (error) { gate = { run: false, reason: `gate-error: ${error instanceof Error ? error.message : String(error)}` }; }
  if (gate.run) return true;
  const who = gate.holder ? ` (holder ${gate.holder}${gate.generation !== undefined ? ` gen ${gate.generation}` : ''})` : '';
  events.push({ graphId: HQ_FENCE_EVENT_SUBJECT, event: 'hq-fenced', detail: `${hq.length} hq-scoped trigger(s) left to the HQ — ${gate.reason}${who}` });
  debug.log('loops.trigger-registry', 'hq-fenced', { skipped: hq.length, reason: gate.reason, holder: gate.holder, generation: gate.generation });
  return false;
}

/** TRIGGER-TICK-NONBLOCKING: a run with a launch row is alive while that row is open and its runner is the recorded process —
 *  read before the run's own ledger exists (the child may not have written it yet), so the in-flight hold never misses it. */
/** TRIGGER-LAUNCH-CAP: last launch start per trigger — the per-tick budget's fairness order. */
const cadenceCache = new Map<string, number | null>();
/**
 * TRIGGER-ORDINARY-SHARE-STARVATION: a trigger's own cadence — cron = the gap between its last two fires (cached per cron ⊕ zone) ·
 * condition = its max_wait fire when it declares one, else `conditionCadenceMin` (policy) · unknown = null (never aged by cadence).
 */
export function triggerCadenceMs(row: Pick<TriggerRow, 'cron' | 'timeZone' | 'condition'>, conditionCadenceMin: number, now: Date): number | null {
  if (row.cron) {
    // the gap that ends at the current window (irregular crons · DST) — cached per cron ⊕ zone ⊕ that window
    const p1 = previousLoopFire(row.cron, now, row.timeZone);
    const key = `${row.cron}|${row.timeZone ?? ''}|${p1 ?? ''}`;
    if (cadenceCache.has(key)) return cadenceCache.get(key)!;
    if (cadenceCache.size > 4096) cadenceCache.clear();
    const p0 = p1 ? previousLoopFire(row.cron, new Date(Date.parse(p1) - 60_000), row.timeZone) : null;
    const ms = p1 && p0 ? Date.parse(p1) - Date.parse(p0) : null;
    cadenceCache.set(key, ms);
    return ms;
  }
  if (row.condition) {
    const c = row.condition;
    return (c.onMaxWait === 'fire' && c.maxWaitMin !== undefined ? c.maxWaitMin : conditionCadenceMin) * 60_000;
  }
  return null;
}

export interface LaunchGroups { admit(row: TriggerRow): { group: string; refused: string | null } }

function launchGroups(db: Database, rows: readonly TriggerRow[], rate: StartRatePolicy, deps: TriggerTickDeps, lint: boolean): LaunchGroups {
  // Seed before any reserve or exempt claim can be mistaken for a pre-upgrade start.
  ensureGroupStartTable(db);
  const g = rate.groups!;
  if (lint) {
    const live = new Map<string, number>();
    for (const row of rows) if (row.cron && row.stage !== 'retired') live.set(sizeGroupOf(g, row), (live.get(sizeGroupOf(g, row)) ?? 0) + 1);
    for (const [id, n] of live) if (n > g.sizeWarn) debug.log('loops.trigger-registry', 'trigger-group-oversized', { group: id, members: n, sizeWarn: g.sizeWarn }, { level: 'warn' });
  }
  return {
    admit: (row) => {
      const id = triggerGroupOf(row);
      const budget = groupBudgetOf(g, id);
      const n = recentGroupStarts(db, deps.now().getTime(), rate.windowSec, id);
      return { group: id, refused: n < budget ? null : `run_concurrency.start_rate.group_budget.${id}=${budget} reached (${n} started in the window)` };
    },
  };
}

const aheadLimit = (): Promise<void> => new Promise(r => setTimeout(r, 2_000));   // one that hangs holds nobody else for longer than this
/** The graphs that go first while the load brake is on (start_rate.shed.first) · none without the brake. */
function shedFirst(deps: TriggerTickDeps): readonly string[] {
  return deps.launchBudget?.summary().shedding ? deps.launcher?.timeouts.startRate?.shed?.first ?? [] : [];
}

function lastLaunchStarts(db: Database): Map<string, string> {
  ensureLaunchTable(db);
  const rows = db.query('SELECT graph_id, MAX(started_at) AS m FROM graph_trigger_launches GROUP BY graph_id').all() as Array<{ graph_id: string; m: string }>;
  return new Map(rows.map(r => [r.graph_id, r.m]));
}

function launchAwareDeps(db: Database, deps: TriggerTickDeps): TriggerTickDeps {
  const launcher = deps.launcher;
  if (!launcher) return deps;
  const base = deps.runLiveness ?? ((graphId: string, runId: string) => ledgerRunLiveness(deps.vars.stateRoot, graphId, runId));
  return { ...deps, runLiveness: async (graphId, runId) => {
    const l = readLaunch(db, runId);
    if (!l) return base(graphId, runId);
    if (l.status !== 'running') return { alive: false, startedAt: l.startedAt, why: `launch ${l.status}` };
    const ledger = await readRunLedgerStatus(deps, graphId, runId);
    if (ledger === 'done') return { alive: false, startedAt: l.startedAt, why: 'ledger status done' };
    const alive = l.pid !== null && l.pidStartedAt !== null ? launcher.alive(l.pid, l.pidStartedAt) : deps.now().getTime() - Date.parse(l.startedAt) < LAUNCH_PID_GRACE_MS;
    // No stale cap: the launch's own timeout (collect step) stops it, so a second run of the same trigger never starts beside it.
    return { alive, startedAt: l.startedAt, why: alive ? `launch pid ${l.pid ?? 'pending'} alive` : `launch pid ${l.pid ?? '?'} gone`, capMs: Number.POSITIVE_INFINITY };
  } };
}

const previousTick = 'skipped: previous tick running';

// Review and DSP defer busy windows. Preserve other owners' existing skip semantics.
function occupiedTick(deps: TriggerTickDeps, graphId: string) {
  const stage = deps.tickStages?.get(graphId);
  if (deps.council?.graphs.has(graphId)) return 'run_concurrency.council: previous tick running';
  return deps.tickLimit && stage?.max === 1 && (stage.name === 'review' || stage.name === 'dsp')
    ? `run_concurrency.${stage.name}_share: 1/${stage.max} children` : previousTick;
}

// The full pass, emitters and --only children share the host registry. Read
// both ledgers INSIDE the immediate transaction which publishes the reservation.
// A graph can report done before its process group empties, so retain its PID.
const FIRST_ASK_FRESH_MS = 15 * 60_000; // not-policy: a waiting graph asks again on every pass (2 to 5 min); one that stopped asking no longer waits
function tickRoom(db: Database, deps: TriggerTickDeps, graphId: string | undefined, isolated: boolean) {
  const use = laneUse(db, deps, graphId, isolated);
  if (!use) return null;
  if ('held' in use) return use.held;
  const { target, used, limit } = use;
  // The cron window can predate the first refusal. Persist that refusal across
  // retries, coalescing and wrapper-only deferrals inside the reservation lock.
  if (graphId !== undefined && target !== 'reflex') {
    if (used >= limit) db.query('INSERT OR IGNORE INTO tick_waits VALUES (?, ?)').run(graphId, deps.now().toISOString());
    else {
      const row = db.query<{ decl_json: string }, [string]>('SELECT decl_json FROM graph_trigger_registry WHERE graph_id = ?').get(graphId);
      const agent = row ? (JSON.parse(row.decl_json) as TriggerDecl).loopAgent : undefined;
      // Agent launches retain their place until the tick itself confirms it ran.
      if (!agent) db.query('DELETE FROM tick_waits WHERE graph = ?').run(graphId);
    }
  }
  // The graph the share names `first` takes a freed slot before the others for as long as it keeps asking. `tick_waits` keeps the first
  // refusal, so the last one is recorded apart.
  const first = typeof target === 'object' ? target.first : undefined;
  if (first && graphId === first) {
    if (used >= limit) db.query('INSERT OR REPLACE INTO tick_asks VALUES (?, ?)').run(first, deps.now().toISOString());
    else db.query('DELETE FROM tick_asks WHERE graph = ?').run(first);
  } else if (used < limit && first && graphId !== undefined) {
    const ask = db.query('SELECT at FROM tick_asks WHERE graph = ?').get(first) as { at: string } | null;
    if (ask && deps.now().getTime() - Date.parse(ask.at) < FIRST_ASK_FRESH_MS) return `run_concurrency.${(target as { name: string }).name}_share: ${first} goes first`;
  }
  if (used < limit) return null;
  if (graphId !== undefined && (target === 'ordinary' || (typeof target === 'object' && target.name === SHORT)) && turnHolder(db) === graphId) return null;
  if (typeof target === 'object') return `run_concurrency.${target.name}_share: ${used}/${limit} children`;
  return target === 'reflex' ? `run_concurrency.reflex_lane.max=${limit} reached (${used} children)`
    : `run_concurrency.tick_spawn: ${used}/${limit} children`;
}

const SHORT = 'short';
/** SHORT-RUNS-OWN-LANE: every loop of the ordinary queue whose last runs were short (median), or that never ran, shares the short slots. A run
 *  that is over the limit now is a long one from this moment, so it gives its short slot back. Loops with a slot of their own are not touched. */
function withShortLane(db: Database, deps: TriggerTickDeps, rows: readonly TriggerRow[], load1: number | null): TriggerTickDeps['tickStages'] {
  const p = deps.tickShort;
  if (!p || deps.tickLimit === undefined) return deps.tickStages;
  const now = deps.now().getTime(), stages = new Map(deps.tickStages);
  const over = new Set(openLaunches(db).filter(l => now - Date.parse(l.startedAt) > p.limitMs).map(l => l.graphId));
  const lane = { name: SHORT, max: load1 === null || load1 > p.busyLoad1 ? p.busyMax : p.max, dedicated: true };
  for (const { graphId, lane: own } of rows)
    if (own !== 'reflex' && !stages.has(graphId) && !over.has(graphId) && (medianRunMin(db, graphId, p.lastRuns) ?? 0) * 60_000 <= p.limitMs) stages.set(graphId, lane);
  return stages;
}

/** The ordinary limit of this moment: the floor plus one slot per waiting think loop, as far as the load allows (thinkBudget). */
function widenedCap(db: Database, deps: TriggerTickDeps, rows: readonly TriggerRow[], load: { load1: number | null; ncpu: number }) {
  const waitingIds = new Set(listDueRetryWait(db, deps.now()).map(f => f.graphId));
  const waiting = rows.filter(row => waitingIds.has(row.graphId) && row.lane !== 'reflex' && !deps.tickStages?.has(row.graphId)).length;
  // The short lane is part of the one ceiling, so the ordinary queue widens that much less while the lane is on.
  const ceiling = Math.max(deps.tickLimit!, deps.tickThink!.ceiling - (deps.tickShort?.max ?? 0));
  return { waitingIds, budget: thinkBudget(deps.tickLimit!, ceiling, waiting, load) };
}

/** TRIGGER-SLOT-REFILL: the waiting graphs a slot is free for now, longest wait first, no more per lane than its free slots. */
export function refillable(db: Database, tickDeps: TriggerTickDeps, skip: ReadonlySet<string> = new Set()): string[] {
  const deps = { ...launchAwareDeps(db, tickDeps) };
  if (!deps.tickLimit || !db.query("SELECT 1 FROM sqlite_master WHERE name = 'tick_waits'").get()) return [];
  const free = new Map<string, number>(); const out: string[] = [];
  const active = listTriggers(db).filter(row => row.stage !== 'retired'); const live = new Set(active.map(row => row.graphId));
  if (deps.tickThink) { // the same limit the pass that starts them uses
    let load: { load1: number | null; ncpu: number } = { load1: null, ncpu: 1 };
    try { load = deps.launcher?.load?.() ?? load; } catch { /* unknown load keeps the floor */ }
    deps.tickStages = withShortLane(db, deps, active, load.load1);
    deps.tickLimit = widenedCap(db, deps, active, load).budget.cap;
  }
  for (const { graph } of db.query('SELECT graph FROM tick_waits ORDER BY since, graph').all() as { graph: string }[]) {
    if (skip.has(graph) || !live.has(graph)) continue;
    const use = laneUse(db, deps, graph, false);
    if (!use || 'held' in use) continue;
    const lane = typeof use.target === 'object' ? use.target.name : use.target;
    const left = free.get(lane) ?? use.limit - use.used;
    if (left > 0) out.push(graph);
    free.set(lane, left - 1);
  }
  return out;
}

/** The lane one graph starts in, its slots and how many are taken now · `held` = the graph's own previous run still has one. */
function laneUse(db: Database, deps: TriggerTickDeps, graphId: string | undefined, isolated: boolean) {
  if (deps.tickLimit === undefined) return null;
  // Keep wrapper handoffs and completed-but-live groups in the same lane as
  // their runner. Stage owners retain all think timeouts and downstream gates.
  const policy = deps.launcher?.timeouts.reflex;
  const reflex = policy ? reflexGraphIds(db) : new Set<string>();
  const share = (id: string) => reflex.has(id) && !deps.tickStages?.get(id)?.dedicated ? 'reflex'
    : deps.tickStages?.get(id) ?? 'ordinary';
  // No requesting graph means an occupancy sample, including completed but live groups.
  const target = graphId === undefined ? 'ordinary' : share(graphId);
  const limit = target === 'reflex' ? policy!.max : target === 'ordinary' ? deps.tickLimit : target.max;
  const sameLane = (id: string) => share(id) === target;
  let used = 0;
  const runners = new Set<string>();
  if (deps.launcher) {
    const seen = new Set<string>();
    const open = openLaunches(db);
    for (const l of open) {
      seen.add(l.runId);
      if (!sameLane(l.graphId)) continue;
      if (l.pid && l.pidStartedAt && !deps.launcher.alive(l.pid, l.pidStartedAt)) continue;
      if (!isolated && l.graphId === graphId) return { held: occupiedTick(deps, graphId) };
      runners.add(l.graphId);
      used++;
    }
    for (const r of db.query('SELECT * FROM tick_groups').all() as {id: string; graph: string; pid: number | null; started: string}[]) {
      if (seen.has(r.id)) continue;
      // A finished runner can leave descendants holding its reservation forever.
      // Its own launch deadline also bounds that group, not just the runner.
      // Never free the slot on a stop request alone: wait until the fenced group
      // is actually gone, and retain the terminal launch and its failure signal.
      const launch = readLaunch(db, r.id);
      if (r.pid !== null && launch && launch.status !== 'running' && launch.timeoutSec > 0
        && deps.now().getTime() - Date.parse(launch.startedAt) > launch.timeoutSec * 1000
        && !open.some(active => active.pid === r.pid && active.pidStartedAt === r.started)
        && deps.launcher.alive(r.pid, r.started)) {
        let stopped: string;
        try { stopped = deps.launcher.stop(r.pid, r.started, { graphId: r.graph, runId: r.id, timedOut: true }); }
        catch (error) { stopped = `stop failed: ${String(error)}`; }
        debug.log('loops.trigger-registry', 'finished-group-timeout', { graphId: r.graph, runId: r.id, pid: r.pid, stopped }, { level: 'warn' });
      }
      if (r.pid !== null && !deps.launcher.alive(r.pid, r.started)) {
        db.query('DELETE FROM tick_groups WHERE id = ?').run(r.id);
        continue;
      }
      if (!sameLane(r.graph)) continue;
      if (!isolated && r.graph === graphId) return { held: occupiedTick(deps, graphId) };
      runners.add(r.graph);
      used++;
    }
  }
  if (deps.isolate) for (const r of readIsolation(db).values()) {
    if (!r.childStartedAt || !sameLane(r.graphId)) continue;
    if (r.childPid ? !deps.isolate.alive(r.childPid, r.childStartedAt)
      : deps.now().getTime() - Date.parse(r.childStartedAt) > deps.isolate.policy.childTimeoutMs) continue;
    // The wrapper and its runner share one reservation. Only the registered
    // owner can spend it, and other passes count it once during handoff.
    if (r.graphId === graphId) {
      if (isolated || r.childPid !== (deps.isolate.selfPid ?? process.pid)) return { held: occupiedTick(deps, graphId) };
      continue;
    }
    if (runners.has(r.graphId)) continue;
    used++;
  }
  // Runs that turned out long stand in the ordinary lane, over its limit if need be: the short lane then starts that many fewer.
  if (typeof target === 'object' && target.name === SHORT) {
    const long = laneUse(db, deps, undefined, isolated);
    if (long && !('held' in long)) used += Math.max(0, long.used - long.limit);
  }
  return { target, used, limit };
}

const ownRunLive = (db: Database, deps: TriggerTickDeps, graphId: string): boolean =>
  !!deps.launcher && openLaunches(db).some(l => l.graphId === graphId && (!l.pid || !l.pidStartedAt || deps.launcher!.alive(l.pid, l.pidStartedAt)));

const landsOrInstalls = (deps: TriggerTickDeps, row: TriggerRow): boolean => !!row.supervisor && !!deps.isolate?.policy.extraSeatFor?.includes(row.supervisor);

/** SET-APART-GETS-ITS-TURN: a landing or install row refused in an earlier pass takes the one place beside the full seats, if no other row has it. */
function takeTurn(db: Database, deps: TriggerTickDeps, row: TriggerRow): void {
  const { graphId } = row, stage = deps.tickStages?.get(graphId);
  if (deps.tickLimit && landsOrInstalls(deps, row) && (!stage || stage.name === SHORT) && !turnHolder(db) && readWaits(db).has(graphId)) setTurn(db, graphId);
}

/** The place is free again when the row's own process and the run it started are gone. */
function freeTurn(db: Database, deps: TriggerTickDeps): void {
  const holder = turnHolder(db), iso = deps.isolate!;
  if (!holder) return;
  const c = readIsolation(db).get(holder);
  const child = !!c?.childStartedAt && (c.childPid ? iso.alive(c.childPid, c.childStartedAt)
    : deps.now().getTime() - Date.parse(c.childStartedAt) <= iso.policy.childTimeoutMs);
  if (!child && !ownRunLive(db, deps, holder)) setTurn(db, null);
}

/** The wait of a refused row: first in line next time, and one letter when it lasts. A row whose own run is still going does not wait. */
async function countWait(db: Database, row: TriggerRow, deps: TriggerTickDeps, events: TickEvent[], why: string): Promise<void> {
  if (ownRunLive(db, deps, row.graphId)) { endWait(db, row.graphId); return; }
  const now = deps.now(), wait = noteWait(db, row.graphId, now.toISOString()), limit = deps.isolate!.policy.noTurnMs;
  const ms = now.getTime() - Date.parse(wait.since);
  if (!limit || wait.told || ms < limit) return;
  const text = `set apart from the pass, and its own process got no turn for ${Math.round(ms / 60_000)} min (since ${wait.since}): ${why}`;
  const card = await safeCard(deps, alarmSeat(row, deps.outcomeCc), `[graph-trigger no turn] ${row.graphId}: ${text}. Nothing is fired from it until it gets one. By hand: eln loop trigger tick --only ${row.graphId}`);
  if (!card.startsWith('card-post-failed:')) waitTold(db, row.graphId, now.getTime());
  events.push({ graphId: row.graphId, event: 'unknown-alarm', detail: `card ${card}: ${text}` });
}

/** EVERY-DUE-LOOP-GETS-A-TURN: after a full pass, who still waits (they go first next time), and one letter for all whose wait lasts too long. */
async function countPutOff(db: Database, rows: readonly TriggerRow[], deps: TriggerTickDeps, events: TickEvent[]): Promise<void> {
  const now = deps.now(), before = readWaits(db), { noTurnMs, noTurnPeriods = 1 } = deps.isolate!.policy;
  const late: { id: string; min: number; why: string }[] = [];
  db.transaction(() => {
    for (const row of rows) {
      const why = deps.putOff?.get(row.graphId);
      if (!why || ownRunLive(db, deps, row.graphId)) { if (before.has(row.graphId)) endWait(db, row.graphId); continue; }
      const wait = noteWait(db, row.graphId, now.toISOString()), ms = now.getTime() - Date.parse(wait.since);
      const period = (row.cron ? triggerCadenceMs(row, 0, now) : null) ?? noTurnMs ?? 0;
      if (noTurnMs && !wait.told && ms >= Math.max(noTurnMs, noTurnPeriods * period)) late.push({ id: row.graphId, min: Math.round(ms / 60_000), why });
    }
  }).immediate();
  // One letter an hour: when many rows stand still they cross their limits one after the other, and that is one fault.
  const lastTold = Math.max(0, ...[...readWaits(db).values()].map(w => w.told));
  if (!late.length || now.getTime() - lastTold < 3_600_000) return; // not-policy: «an hour» is the unit of the letter
  late.sort((a, b) => b.min - a.min);
  const text = `${late.length} loop(s) are due and got no turn: ${late.slice(0, 10).map(l => `${l.id} ${l.min} min`).join(', ')}${late.length > 10 ? ', …' : ''}. Reason of the first: ${late[0]!.why}`; // not-policy: ten names fit a letter
  const card = await safeCard(deps, deps.launcher?.timeouts.reserve?.cardTo ?? 'GUARDIAN', `[graph-trigger no turn] ${text}. By hand: eln loop trigger tick --only ${late[0]!.id}`);
  if (!card.startsWith('card-post-failed:')) for (const l of late) waitTold(db, l.id, now.getTime());
  events.push({ graphId: late[0]!.id, event: 'unknown-alarm', detail: `card ${card}: ${text}` });
}

/** True if a wrapper owns this row or must wait. Failed spawns fall back to in-process execution. */
async function handOffIsolated(db: Database, row: TriggerRow, deps: TriggerTickDeps, events: TickEvent[],
  cur: IsolationRow): Promise<boolean> {
  const iso = deps.isolate!;
  const nowMs = deps.now().getTime();
  let at = deps.now().toISOString();
  const childLive = cur.childPid !== null && cur.childStartedAt !== null && iso.alive(cur.childPid, cur.childStartedAt);
  const held = () => {
    const detail = occupiedTick(deps, row.graphId);
    events.push({ graphId: row.graphId, event: detail === previousTick ? 'skipped-in-flight' : 'deferred', detail });
  };
  // A row released by its own still-running child: never run it here beside that child — wait until the child is gone.
  if (!cur.isolated) { if (childLive) held(); return childLive; }
  // A launch in flight (marker written before the spawn · the child registers its own pid): never a second child.
  if (cur.childPid === null && cur.childStartedAt !== null && nowMs - Date.parse(cur.childStartedAt) <= iso.policy.childTimeoutMs) { held(); return true; }
  if (childLive && cur.childPid !== null && cur.childStartedAt !== null) {
    const age = nowMs - Date.parse(cur.childStartedAt);
    if (age <= iso.policy.childTimeoutMs) { held(); return true; }
    const how = iso.stop(cur.childPid, cur.childStartedAt);
    events.push({ graphId: row.graphId, event: 'row-isolate-timeout', detail: `own-process pass pid ${cur.childPid} ran ${Math.round(age / 1000)}s > ${iso.policy.childTimeoutMs / 1000}s — ${how}` });
    if (iso.alive(cur.childPid, cur.childStartedAt)) { held(); return true; }
    recordChild(db, row.graphId, null, null, at, { resetFastRuns: true });
    if (row.condition) {
      const why = `its pass was cut after ${Math.round(age / 1000)}s (limit ${iso.policy.childTimeoutMs / 1000}s)`;
      // One letter an episode, at the same count of misses that moves a row to its own process.
      if (recordNoAnswer(db, row.graphId, why, at) === iso.policy.quarantineAfter) {
        const card = await safeCard(deps, alarmSeat(row, deps.outcomeCc), `[graph-trigger no answer] ${row.graphId}: ${why}, ${iso.policy.quarantineAfter} times in a row. Nothing is fired from it until a pass finishes.`);
        events.push({ graphId: row.graphId, event: 'unknown-alarm', detail: `card ${card}: ${why}` });
      }
    }
  }
  let child: { pid: number; pidStartedAt: string };
  let reserved = false;
  const leaseRef: { ms: number | null } = { ms: null };
  try {
    const reason = await reserveStart(db, deps, stamp => {
      at = stamp;
      takeTurn(db, deps, row);
      const why = tickRoom(db, deps, row.graphId, true);
      if (why) return why;
      const current = readIsolation(db).get(row.graphId);
      if (current?.childStartedAt && current.childStartedAt !== cur.childStartedAt) return previousTick;
      recordChild(db, row.graphId, null, at, at);
      return true;
    }, leaseRef);
    if (typeof reason === 'string') {
      if (reason === previousTick) held();
      else {
        events.push({ graphId: row.graphId, event: 'deferred', detail: reason });
        await countWait(db, row, deps, events, reason);
      }
      return true;
    }
    reserved = true;
    child = await iso.launch(row.graphId);
  } catch (error) {
    if (!reserved) {
      events.push({ graphId: row.graphId, event: 'row-isolate-error', detail: `reservation failed: ${error}` });
      return true;
    }
    // Nothing was started: the row runs in-process this tick (never lost).
    try {
      db.transaction(() => {
        recordChild(db, row.graphId, null, null, at);
        clearStartInflight(db, deps, leaseRef.ms);
      }).immediate();
    } catch { /* the marker ages out after child_timeout_sec */ }
    events.push({ graphId: row.graphId, event: 'row-isolate-error', detail: `launch failed — runs in-process this tick: ${error instanceof Error ? error.message : String(error)}` });
    return false;
  }
  // A child IS running from here on: never fall back to in-process, even if recording its pid fails (it registers itself).
  try {
    db.transaction(() => {
      recordChild(db, row.graphId, child.pid, child.pidStartedAt, at);
      endWait(db, row.graphId);
      completeStartClock(db, deps, leaseRef.ms);
    }).immediate();
    events.push({ graphId: row.graphId, event: 'row-isolate-launched', detail: `own process pid ${child.pid} (--only ${row.graphId})` });
  } catch (error) {
    try { completeStartClock(db, deps, leaseRef.ms); } catch { /* best effort */ }
    events.push({ graphId: row.graphId, event: 'row-isolate-error', detail: `child pid ${child.pid} started but not recorded (it registers itself): ${error instanceof Error ? error.message : String(error)}` });
  }
  return true;
}

/**
 * TRIGGER-DEFER-COALESCE (12-09 12:5x KST): a window deferred by the run cap keeps its attempt, so it never ages out — HQ held
 * 544 retry-wait rows (gate-desk 14 · steward-mail 14 · back to 12-08 15:48) and every full pass re-admitted each one (a `ps`
 * per open launch per row): the pass took ~4 min, so gate-desk (cooldown 0) ran once per ~4 min while the pregate desk queued
 * 86 with 0 running, and the cap's slots went to replays of hours-old windows. A cap-deferred window older than this graph's
 * newest window is covered by that newer one (one pass of a graph = the latest state; restart catch-up already fires only the
 * latest window): it is recorded `stale-skipped` once and never replayed. The newest window keeps waiting for room.
 */
function coalesceCapDeferred(db: Database, deps: TriggerTickDeps, graphId: string, rows: Record<string, unknown>[], events: TickEvent[], keepRequests = false): Record<string, unknown>[] {
  // A window that carries a request names its hosts: only a request that covers them takes its place (coveredRetriesStepAside).
  const capDeferred = (raw: Record<string, unknown>): boolean => raw.status === 'retry-wait' && !(keepRequests && raw.event_input) && String(raw.error ?? '').startsWith('deferred: run_concurrency');
  if (!rows.some(capDeferred)) return rows;
  const coverage = deps.council?.graphs.has(graphId) ? " AND status = 'done'" : '';
  const newest = (db.query('SELECT MAX(window) AS w FROM graph_trigger_fires WHERE graph_id = ?' + coverage).get(graphId) as { w: string | null } | null)?.w ?? null;
  if (!newest) return rows;
  const at = deps.now().toISOString();
  return rows.filter(raw => {
    const w = String(raw.window);
    if (!capDeferred(raw) || w >= newest) return true;
    let skipped = false;
    try {
      skipped = writeFireGuarded(db, deps, graphId, w, { status: 'stale-skipped', next_retry_at: null, error: `coalesced: cap-deferred window covered by newer ${newest}` }, at,
        { status: 'retry-wait', attempt: Number(raw.attempt) });
    } catch { return true; } // a failed write keeps the row as it was (retried next tick)
    if (skipped) events.push({ graphId, window: w, event: 'stale-skipped', detail: `cap-deferred window coalesced into newer ${newest}` });
    return !skipped;
  });
}

// Count scheduled windows, including missing rows when isolation or single-flight held the cron.
// A fresh launch still has this window to finish. A refused fire is observable immediately.
async function councilIncident(db: Database, row: TriggerRow, deps: TriggerTickDeps, events: TickEvent[]) {
  if (!row.cron || !deps.council) return;
  const { missed, cardTo } = deps.council;
  const { graphId } = row;
  let window = previousLoopFire(row.cron, deps.now(), row.timeZone);
  const read = db.query<{ status: FireStatus; error: string | null }, [string, string]>(
    'SELECT status, error FROM graph_trigger_fires WHERE graph_id = ? AND window = ?');
  // Windows from before the last stop or start of this trigger are not misses: nobody asked it to run then (12-23: a council stopped by
  // the CEO's order was reported as «missed» ten minutes after it was started again).
  const since = (db.query('SELECT updated_at AS at FROM graph_trigger_registry WHERE graph_id = ?').get(graphId) as { at: string } | null)?.at ?? row.registeredAt;
  const causes: string[] = [];
  const current = window;
  let through = '';
  while (window && causes.length < missed) {
    const fire = read.get(graphId, window);
    if (window < since) return;
    if (fire?.status === 'done') return;
    const hold = window !== current ? undefined : events.find(e => e.graphId === graphId && e.event === 'deferred'
      && (!e.window || e.window === window))?.detail;
    if (window !== current || hold || (fire && fire.status !== 'running' && fire.status !== 'dispatched')) {
      through ||= window;
      causes.push(fire?.error ?? hold ?? fire?.status ?? 'no fire recorded');
    }
    if (causes.length === missed) break;
    window = previousLoopFire(row.cron, new Date(Date.parse(window) - 60_000), row.timeZone);
  }
  if (causes.length < missed) return;
  const detail = `[Council incident] ${graphId} missed ${missed} consecutive windows through ${through}. Cause: ${[...new Set(causes)].join(' / ')}`;
  db.exec(`CREATE TABLE IF NOT EXISTS council_alerts (
    graph TEXT, window TEXT, recipient TEXT, PRIMARY KEY(graph, window, recipient))`);
  for (const to of new Set([row.owner, cardTo].filter(Boolean))) {
    if (!db.query('INSERT OR IGNORE INTO council_alerts VALUES (?, ?, ?)').run(graphId, through, to).changes) continue;
    const card = await safeCard(deps, to, detail);
    if (card.startsWith('card-post-failed:'))
      db.query('DELETE FROM council_alerts WHERE graph = ? AND window = ? AND recipient = ?').run(graphId, through, to);
    events.push({ graphId, window: through, event: 'council-incident', detail: `${detail} → ${to} ${card}` });
  }
}

// One durable claim per uninterrupted series of full samples, shared by emitters and full passes.
async function observeThinkSlots(db: Database, deps: TriggerTickDeps, events: TickEvent[]) {
  if (!deps.saturation || !deps.tickLimit) return;
  const { windowMin, cardTo } = deps.saturation;
  const incident = db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS think_saturation (id INTEGER PRIMARY KEY, since INTEGER, claimed INTEGER)');
    const full = tickRoom(db, deps, undefined, false);
    if (!full) {
      db.run('DELETE FROM think_saturation');
      return;
    }
    const now = deps.now().getTime();
    db.query('INSERT OR IGNORE INTO think_saturation VALUES (1, ?, 0)').run(now);
    const row = db.query('UPDATE think_saturation SET claimed = 1 WHERE claimed = 0 AND since <= ? RETURNING since')
      .get(now - windowMin * 60_000) as { since: number } | null;
    if (row) return { since: row.since, full };
  }).immediate();
  if (!incident) return;
  const since = new Date(incident.since).toISOString();
  const body = `[Trigger saturation] ${incident.full} since ${since}. Check the oldest waiting triggers and live runners.`;
  const card = await safeCard(deps, cardTo, body);
  if (card.startsWith('card-post-failed:'))
    db.query('UPDATE think_saturation SET claimed = 0 WHERE since = ?').run(incident.since);
  events.push({ graphId: deps.saturation.subject, event: 'think-saturated', detail: `${body} → ${cardTo} ${card}` });
}

/** One tick over every registered trigger. Safe to run concurrently: every state change is a guarded update. */
export async function tickTriggers(db: Database, tickDeps: TriggerTickDeps, options: { only?: string; /** a refill pass: the full pass's rules on these rows alone, none of its registry-wide duties */ rows?: readonly string[] } = {}): Promise<TickEvent[]> {
  const events: TickEvent[] = [];
  const deps = { ...launchAwareDeps(db, tickDeps) };
  // The live serial scheduler and its --only children share one clock. The parallel
  // runner (no row isolation) has no serial pass to pace.
  const pace = deps.isolate && deps.launcher?.timeouts.startRate?.pacing;
  if (pace) {
    deps.pacing = { gapMs: pace.gapMs, until: deps.now().getTime() + pace.untilMs, leaseMs: pace.leaseMs, sleptMs: 0 };
    db.exec('CREATE TABLE IF NOT EXISTS trigger_start_clock (id INTEGER PRIMARY KEY, ms INTEGER NOT NULL)');
  }
  db.exec('CREATE TABLE IF NOT EXISTS tick_waits (graph TEXT PRIMARY KEY, since TEXT NOT NULL)');
  if (deps.tickLimit) db.exec(`CREATE TABLE IF NOT EXISTS tick_groups (id TEXT PRIMARY KEY, graph TEXT, pid INTEGER, started TEXT);
    CREATE TABLE IF NOT EXISTS tick_asks (graph TEXT PRIMARY KEY, at TEXT NOT NULL)`);
  // Independent graphs must not wait for another graph's runner or card I/O. Each row still
  // processes its own windows in order; allSettled keeps the DB alive even on an unexpected error.
  const active = listTriggers(db).filter(row => row.stage !== 'retired');
  const candidates = options.only ? active.filter(row => options.only === row.graphId)
    : options.rows ? active.filter(row => options.rows!.includes(row.graphId)) : active;
  // SUPERVISOR-RESERVE-RESHAPE: the reserve's candidates are classed from the registered declarations once per tick — a reflex-lane
  // trigger keeps its own lane, a batch (run cap > supervisor_reserve.batch_over_sec) runs in the ordinary share under its cap.
  // Classed over EVERY registered trigger (not the `--only` subset) so an isolated child counts the shares exactly like the full pass.
  if (deps.launcher && (deps.launcher.timeouts.reserve || deps.launcher.timeouts.perGraphRange || deps.launcher.timeouts.startRate?.groups)) {
    deps.launcher = { ...deps.launcher, timeouts: classifyReserve(deps.launcher.timeouts, active, deps.vars.stateRoot) };
    const out = deps.launcher.timeouts.reserve?.excluded;
    if (out && !options.only) debug.log('loops.trigger-registry', 'reserve-classed', { members: deps.launcher.timeouts.reserve!.graphs.length, inputs: deps.launcher.timeouts.reserve!.inputs?.length ?? 0, excluded: out });
  }
  // No await unless a gate is asked: callers rely on the first claim happening synchronously (overlapping ticks dedupe).
  const hqAllowed = !deps.hqGate || !candidates.some(row => triggerScope(row) === 'hq') ? true : await hqShareAllowed(candidates, deps, events);
  const allowed = candidates.filter(row => hqAllowed || triggerScope(row) === 'host');
  const guardian = !options.only && !options.rows && allowed.find(row => deps.tickStages?.get(row.graphId)?.name === 'facts' && row.stage === 'live');
  if (guardian) {
    try { deps.watchFacts?.(deps.now(), guardian.registeredAt); }
    catch (error) { debug.log('loops.trigger-registry', 'facts-watch-failed', { error: String(error) }); }
  }
  // The gate counts only shared starts. Every process that ticks the registry
  // (full pass · `--only` own-process passes · emit ticks) reads the same rows inside its claim transaction, so together they stay
  // under start_rate.max and only real launches count.
  const startRate = deps.launcher?.timeouts.startRate;
  let load: { load1: number | null; ncpu: number } = { load1: null, ncpu: 1 };
  if (startRate || deps.tickThink) {
    try { load = deps.launcher?.load?.() ?? load; } catch { /* unknown load keeps the think floor */ }
  }
  let due: Set<string> | undefined;
  let oldestDeferred: Map<string, string> | undefined;
  if (deps.tickThink && deps.tickLimit !== undefined) {
    // Count the registry-wide queue even for --only. Coalesced windows need just one slot per graph.
    const now = deps.now();
    deps.tickStages = withShortLane(db, deps, active, load.load1);
    const { budget, waitingIds } = widenedCap(db, deps, active.filter(row => hqAllowed || triggerScope(row) === 'host'), load);
    due = waitingIds;
    deps.tickLimit = budget.cap;
    try { deps.tickThink.report({ at: now.toISOString(), event: 'tick-think-cap', only: options.only, ...budget }); }
    catch (error) { debug.log('loops.trigger-registry', 'tick-think-cap-log-error', { error: String(error) }); }
  }
  if (startRate) {
    const reservedSet = new Set([...(deps.launcher!.timeouts.reserve?.graphs ?? []), ...(startRate.priorityReserve ?? [])].filter(id => !startRate.capacityReserve?.includes(id)));
    const prioritySet = new Set(startRate.priorityReserve ?? []);
    deps.launchHeld = new Map();
    deps.launchBudget = startRateGate(startRate, load, () => recentLaunchStarts(db, deps.now().getTime(), startRate.windowSec),
      () => recentReservedStarts(db, deps.now().getTime(), startRate.windowSec, reservedSet),
      () => recentPriorityStarts(db, deps.now().getTime(), startRate.windowSec, prioritySet),
      () => recentForcedStarts(db, deps.now().getTime(), startRate.windowSec));
    if (startRate.groups) deps.launchGroups = launchGroups(db, listTriggers(db), startRate, deps, !options.only);
  }
  const isolated = new Set<string>();
  // HQ-LOAD-WATCH-HEALS: while HQ is over its load line, a listed trigger keeps a gap between two starts. A supervisor is never held.
  const spacedMs = new Map(readHqRelief(deps.vars.stateRoot, deps.now().getTime()).spacedMs);
  let orderedHolds: ReturnType<typeof readMeasuredCpuHolds> = [];
  try {
    orderedHolds = readMeasuredCpuHolds(deps.vars.stateRoot, deps.now().getTime());
    for (const hold of orderedHolds) spacedMs.set(hold.graph, Math.max(spacedMs.get(hold.graph) ?? 0, hold.gap));
  } catch (error) { debug.log('loops.trigger-registry', 'measured-cpu-ledger-unreadable', { error: String(error) }, { level: 'warn' }); }
  const spacedLast = spacedMs.size && deps.launcher ? lastLaunchStarts(db) : null;
  const spacedUntil = (id: string): number | null => {
    const gap = spacedMs.get(id), last = spacedLast?.get(id);
    if (!gap || !last || deps.launcher?.timeouts.reserve?.graphs.includes(id)) return null;
    const until = Date.parse(last) + gap;
    return until > deps.now().getTime() ? until : null;
  };
  const rows = [...allowed];
  // TRIGGER-LAUNCH-CAP: with the budget on, supervisor-reserve graphs go first, then the longest-waiting (oldest last launch) — a
  // trigger deferred by the budget is first in line next tick, so no fixed order starves.
  if (deps.launchBudget) {
    const reserved = new Set(deps.launcher!.timeouts.reserve?.graphs ?? []);
    // SUPERVISOR-RESERVE-RESHAPE: then the supervisors' other KPI inputs (supervisor_reserve inputs — ordinary share, first in line)
    const inputs = new Set(deps.launcher!.timeouts.reserve?.inputs ?? []);
    const last = lastLaunchStarts(db);
    // TRIGGER-ORDINARY-SHARE-STARVATION C2: a starved ordinary trigger (last start older than cadence_factor × its cadence, or a window
    // waiting on the cap past wait_max_min) goes ahead of the inputs — the inputs' 1–2 min cadences took the whole share every pass.
    const aging = deps.launchBudget && startRate?.aging;
    const aged = new Set<string>();
    if (aging) {
      const nowMs = deps.now().getTime(); const oldest = oldestCapDeferredWindows(db);
      oldestDeferred = oldest;
      for (const row of rows) {
        if (reserved.has(row.graphId) || row.lane === 'reflex') continue;
        if (ordinaryAged(aging, nowMs, last.get(row.graphId), triggerCadenceMs(row, aging.conditionCadenceMin, deps.now()), oldest.get(row.graphId))) aged.add(row.graphId);
      }
      if (aged.size && !options.only) debug.log('loops.trigger-registry', 'aged-first', { aged: aged.size, sample: [...aged].slice(0, 10) });
    }
    rows.sort((a, b) => Number(reserved.has(b.graphId)) - Number(reserved.has(a.graphId))
      || Number(aged.has(b.graphId)) - Number(aged.has(a.graphId))
      // among the starved the oldest last start goes first, an input or not
      || (aged.has(a.graphId) ? 0 : Number(inputs.has(b.graphId)) - Number(inputs.has(a.graphId)))
      || (last.get(a.graphId) ?? '').localeCompare(last.get(b.graphId) ?? ''));
  }
  // Rank due capacity retries by their first uncovered refusal, including coalesced windows.
  // Keep the start-rate order for ties. Isolated wrappers compete in this same order.
  const isolation = deps.isolate && !options.only ? readIsolation(db) : undefined;
  const byAge = (stamp: (r: TriggerRow) => string | undefined) => rows.sort((a, b) => {
    const left = stamp(a), right = stamp(b);
    return left && right ? left.localeCompare(right) : Number(!!right) - Number(!!left);
  });
  if (isolation) byAge(r => {
    const entry = isolation.get(r.graphId);
    return entry?.isolated ? entry.updatedAt : undefined;
  });
  if (deps.tickLimit && !options.only) {
    const oldest = new Map(oldestDeferred ?? oldestCapDeferredWindows(db));
    const ready = due ?? new Set(listDueRetryWait(db, deps.now()).map(f => f.graphId));
    const waits = db.query('SELECT graph, since FROM tick_waits').all() as { graph: string; since: string }[];
    for (const w of waits) oldest.set(w.graph, w.since);
    byAge(r => r.lane !== 'reflex' && (ready.has(r.graphId) || isolation?.get(r.graphId)?.isolated)
      ? oldest.get(r.graphId) : undefined);
  }
  const first = shedFirst(deps);
  const starved = new Set<string>();
  let starvedOldest: Map<string, string> | undefined;
  if (deps.launchBudget && startRate?.aging) {
    const oldest = oldestDeferred ?? oldestCapDeferredWindows(db);
    starvedOldest = oldest;
    for (const row of rows) if (oldest.has(row.graphId) && capDeferredSinceLastStart(db, row.graphId) >= startRate.aging.starvedAfter) starved.add(row.graphId);
    if (deps.launchBudget.shedding) rows.sort((a, b) => Number(starved.has(b.graphId)) - Number(starved.has(a.graphId)) || (starved.has(a.graphId) && starved.has(b.graphId) ? oldest.get(a.graphId)!.localeCompare(oldest.get(b.graphId)!) : 0));
  }
  if (first.length) rows.sort((a, b) => Number(starved.has(b.graphId)) - Number(starved.has(a.graphId)) || (starved.has(a.graphId) && starved.has(b.graphId) ? starvedOldest!.get(a.graphId)!.localeCompare(starvedOldest!.get(b.graphId)!) : 0) || Number(first.includes(b.graphId)) - Number(first.includes(a.graphId)));
  // SET-APART-GETS-ITS-TURN · EVERY-DUE-LOOP-GETS-A-TURN: last sort = first in line. Every row that was put off goes before the rows that were
  // not: landing and install rows, then the fast lane, the rows set apart and the ones the load brake lets go first, then the rest; inside each the longest wait.
  const waits = isolation ? readWaits(db) : undefined;
  if (isolation) { freeTurn(db, deps); deps.putOff = new Map(); }
  if (waits?.size) {
    const place = new Map(rows.filter(r => waits.has(r.graphId))
      .map(r => [r.graphId, (landsOrInstalls(deps, r) ? '0' : r.lane === 'reflex' || isolation!.get(r.graphId)?.isolated || first.includes(r.graphId) ? '1' : '2') + waits.get(r.graphId)!.since]));
    byAge(r => place.get(r.graphId));
  }
  // Isolation delegates execution only. The full pass still owns alarms for deferred --only windows.
  const starvationCards = options.only || options.rows ? null : supervisorStarvation(db, allowed, deps, events);
  const durations = new Map<string, number>();
  const passStarted = Date.now();
  // TRIGGER-ROW-ISOLATE: with isolation on, a full pass runs its in-process rows one after another so each row's time is its own
  // (concurrently, a synchronous wait in one row inflates every row's wall time and the culprit cannot be named). Runs are
  // detached (launcher) and isolated rows are out of the pass, so the serial pass stays short; without isolation (unit sims ·
  // `--only`) rows stay concurrent as before.
  const serial = !!deps.isolate && !options.only;
  // Scheduled waits are not slow probes and must not earn isolation strikes.
  const activeMs = () => Date.now() - (deps.pacing?.sleptMs ?? 0);
  const stepRow = (row: TriggerRow) => { const t0 = activeMs(); return (async () => {
    const now = deps.now();
    const at = now.toISOString();
    if (row.condition?.expiresAt && now.getTime() >= Date.parse(row.condition.expiresAt)) {
      const changed = db.query("UPDATE graph_trigger_registry SET stage = 'retired', updated_at = ? WHERE graph_id = ? AND stage != 'retired'").run(at, row.graphId).changes;
      if (changed) {
        events.push({ graphId: row.graphId, event: 'expired', detail: `condition expired at ${row.condition.expiresAt}` });
        debug.log('loops.trigger-registry', 'expired', { graphId: row.graphId, expiresAt: row.condition.expiresAt, at });
      }
      return;
    }
    // 0. threshold already met (default cutoverAfter 0 · or the global override): cut over before firing, so this window runs live.
    if (row.stage === 'shadow' && row.legacy && row.shadowSuccesses >= effectiveCutoverAfter(row, deps.cutoverAfterOverride)
      && await cutover(db, row, deps, events, `at threshold ${effectiveCutoverAfter(row, deps.cutoverAfterOverride)}`)) row.stage = 'live';
    // 0b. LOOP-RETRY-WAIT-STUCK: claim and dispatch due retry-wait rows BEFORE new cron/condition fires so a busy
    // condition edge or cron cadence can never starve an overdue retry-wait row.
    // 0c. Reap any `running` fire whose run ledger already shows `done` before checking in-flight holds on the beat.
    let openRunning: Record<string, unknown>[] = [];
    try { openRunning = readOpenRows(db, deps, row.graphId, ['running']); } catch { /* handled by retry-read-error below */ }
    for (const raw of openRunning) {
      const runId = raw.run_id ? String(raw.run_id) : null;
      if (!runId) continue;
      const launched = deps.launcher ? readLaunch(db, runId) : null;
      const ledger = launched?.status === 'done' ? 'done' : await readRunLedgerStatus(deps, row.graphId, runId);
      if (ledger !== 'done') continue;
      if (row.loopAgent) {
        if (launched) await collectLaunch(db, row, String(raw.window), Number(raw.attempt), launched, deps.launcher!, deps, events, fireCause(row, raw.cause));
        continue;
      }
      const reapNow = deps.now();
      const reapAt = reapNow.toISOString();
      if (launched?.status === 'running') finishLaunch(db, runId, 'done', reapAt, null);
      const rw = String(raw.window); const rAttempt = Number(raw.attempt);
      const checkAt = new Date(reapNow.getTime() + row.goalDeadlineMin * 60_000).toISOString();
      try {
        if (!writeFireGuarded(db, deps, row.graphId, rw, { status: 'dispatched', dispatched_at: raw.dispatched_at ? String(raw.dispatched_at) : reapAt, check_at: checkAt, error: null }, reapAt, { status: 'running', attempt: rAttempt })) continue;
        events.push({ graphId: row.graphId, window: rw, cause: fireCause(row, raw.cause), event: 'fired', detail: `attempt ${rAttempt} run ${runId} (collected from run ledger done)` });
      } catch { /* retry-write / Step 2 covers concurrent writers */ }
    }
    const window = row.cron ? previousLoopFire(row.cron, now, row.timeZone) : null;
    const retriedWindows = new Set<string>();
    // NO-INSTALL-IN-A-SET-WINDOW: nothing of this row starts, a repeat neither. Its requests are not consumed and start when the window ends.
    const spaced = spacedUntil(row.graphId);
    if (spaced) {
      events.push({ graphId: row.graphId, event: 'load-held', detail: `HQ is over its load line: no start before ${new Date(spaced).toISOString()} (host-load-relief.yaml#hq)` });
      const last = spacedLast?.get(row.graphId);
      for (const hold of orderedHolds) if (hold.graph === row.graphId && last && Date.parse(last) + hold.gap > now.getTime() && hold.at < now.getTime()) {
        try { verifyMeasuredCpuHold(deps.vars.stateRoot!, hold.order_id, now.getTime()); }
        catch (error) { debug.log('loops.trigger-registry', 'measured-cpu-verify-failed', { error: String(error) }, { level: 'warn' }); }
      }
    }
    const noStart = !!spaced || noInstallNow(row.graphId, deps.vars.stateRoot, now, events);
    const runDueRetry = async (raw: Record<string, unknown>): Promise<void> => {
      if (noStart || raw.status !== 'retry-wait') return;
      const w = String(raw.window); const attempt = Number(raw.attempt);
      // Keep earlier council claims pending for coverage, without replaying the backlog ahead of this hour.
      if (window && w < window && deps.council?.graphs.has(row.graphId)
        && String(raw.error).startsWith('deferred: run_concurrency')) return;
      if (!isRetryDue(raw.next_retry_at, deps.now().getTime())) return;
      const others = openRuns(db, row.graphId, w);
      if (others.length && await inFlightHold(others, row, deps, events, w)) return; // stays retry-wait; the next tick re-checks
      // Claim the retry with a guarded update so two concurrent ticks cannot both re-run it.
      let claimed = false;
      try {
        claimed = writeFireGuarded(db, deps, row.graphId, w, { status: 'running', attempt: attempt + 1, next_retry_at: null }, deps.now().toISOString(), { status: 'retry-wait', attempt });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        events.push({ graphId: row.graphId, window: w, event: 'retry-write-error', detail: why });
        debug.log('loops.trigger-registry', 'retry-write-error', { graphId: row.graphId, window: w, attempt, why }, { level: 'warn' });
        return;
      }
      if (!claimed) return;
      retriedWindows.add(w);
      const current = rowFrom(db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(row.graphId) as Record<string, unknown>, db);
      await dispatch(db, { ...current, stage: String(raw.stage) as TriggerStage }, w, attempt + 1, deps, events, true);
    };
    if (!noStart && row.condition?.coalescePending) await stepAside(db, row, deps, events);
    let dueRetries: Record<string, unknown>[] = [];
    try { dueRetries = readOpenRows(db, deps, row.graphId, ['retry-wait']); }
    catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      events.push({ graphId: row.graphId, event: 'retry-read-error', detail: why });
      debug.log('loops.trigger-registry', 'retry-read-error', { graphId: row.graphId, why }, { level: 'warn' });
    }
    dueRetries = coalesceCapDeferred(db, deps, row.graphId, dueRetries, events, !!row.condition?.coalescePending);
    for (const raw of dueRetries) await runDueRetry(raw);
    // 1. due window (cron) or predicate edge (condition)
    if (row.condition && !noStart) await conditionStep(db, row, row.condition, deps, events);
    const quietBlocked = Boolean(
      window
      && deps.quietWindowPolicy
      && isNowInQuietWindow(now, deps.quietWindowPolicy)
      && !isQuietWindowExempt(row.graphId, deps.quietWindowPolicy),
    );
    if (window && quietBlocked) {
      events.push({
        graphId: row.graphId,
        window,
        event: 'quiet-window-skipped',
        detail: `deferred during release quiet window ${deps.quietWindowPolicy!.quietWindow.start}-${deps.quietWindowPolicy!.quietWindow.end}`,
      });
    }
    const cronOpen = window && !quietBlocked && !db.query('SELECT 1 FROM graph_trigger_fires WHERE graph_id = ? AND window = ?').get(row.graphId, window)
      && now.getTime() - Date.parse(window) <= row.staleAfterMin * 60_000 ? openRuns(db, row.graphId, window) : [];
    const cronHeld = cronOpen.length > 0 && await inFlightHold(cronOpen, row, deps, events, window!);
    if (window && !quietBlocked && !cronHeld && !spaced) { // a held window is not claimed: the newest one starts when the gap is over
      const claimed = db.query(`INSERT OR IGNORE INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, cause)
        VALUES (?, ?, ?, ?, ?, ?, 'cron')`).run(row.graphId, window, row.stage,
          now.getTime() - Date.parse(window) > row.staleAfterMin * 60_000 ? 'stale-skipped' : 'running', 1, at).changes === 1;
      const fire = listFires(db, row.graphId, 1).find(f => f.window === window);
      if (claimed && fire?.status === 'stale-skipped') events.push({ graphId: row.graphId, window, event: 'stale-skipped', detail: `due ${window} older than ${row.staleAfterMin}m` });
      else if (claimed) await dispatch(db, row, window, 1, deps, events);
      else if (fire?.status === 'running' || fire?.status === 'dispatched' || fire?.status === 'done') events.push({ graphId: row.graphId, window, event: 'deduped', detail: `already ${fire.status}` });
    }
    // 2. goal checks and retries on open windows of this trigger
    let open: Record<string, unknown>[] = [];
    try { open = readOpenRows(db, deps, row.graphId, ['running', 'dispatched', 'retry-wait']); }
    catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      events.push({ graphId: row.graphId, event: 'retry-read-error', detail: why });
      debug.log('loops.trigger-registry', 'retry-read-error', { graphId: row.graphId, why }, { level: 'warn' });
    }
    open = coalesceCapDeferred(db, deps, row.graphId, open, events, !!row.condition?.coalescePending); // this tick's own new window may have just deferred too
    for (const raw of open) {
      const w = String(raw.window); const attempt = Number(raw.attempt);
      if (retriedWindows.has(w) || events.some(e => e.graphId === row.graphId && e.window === w && e.event === 'deferred')) continue;
      const nowMs = deps.now().getTime();
      if (raw.status === 'running') {
        const launched = deps.launcher && raw.run_id ? readLaunch(db, String(raw.run_id)) : null;
        if (launched) { await collectLaunch(db, row, w, attempt, launched, deps.launcher!, deps, events, fireCause(row, raw.cause)); continue; }
        // Crash recovery: a run claimed by a tick that died never reports; past the goal deadline it counts as failed.
        const staleAt = Date.parse(String(raw.updated_at)) + (row.goalDeadlineMin + RUNNING_GRACE_MIN) * 60_000;
        if (nowMs < staleAt) continue;
        // TRIGGER-SINGLE-FLIGHT: a runner that is verifiably alive did not die — keep its claim until the stale cap (2 × deadline).
        if (raw.run_id && await runStillHolds(row, String(raw.run_id), String(raw.updated_at), deps)) continue;
        if (!writeFireGuarded(db, deps, row.graphId, w, { status: 'running' }, deps.now().toISOString(), { status: 'running', attempt })) continue;
        await fail(db, row, w, attempt, 'run claimed but never reported (tick died mid-run)', deps, events);
      } else if (raw.status === 'dispatched') {
        const goal = goalHolds(row, w, deps.vars);
        if (goal.ok) {
          if (!writeFireGuarded(db, deps, row.graphId, w, { status: 'done', next_retry_at: null, error: null }, deps.now().toISOString(), { status: 'dispatched', attempt })) continue;
          events.push({ graphId: row.graphId, window: w, event: 'done', detail: goal.why });
          if (String(raw.stage) === 'shadow' && row.stage === 'shadow') {
            db.query('UPDATE graph_trigger_registry SET shadow_successes = shadow_successes + 1, updated_at = ? WHERE graph_id = ?').run(deps.now().toISOString(), row.graphId);
            const fresh = rowFrom(db.query('SELECT * FROM graph_trigger_registry WHERE graph_id = ?').get(row.graphId) as Record<string, unknown>, db);
            if (fresh.shadowSuccesses >= effectiveCutoverAfter(fresh, deps.cutoverAfterOverride) && fresh.legacy) await cutover(db, fresh, deps, events);
          }
        } else if (raw.check_at && nowMs >= Date.parse(String(raw.check_at))) {
          if (!writeFireGuarded(db, deps, row.graphId, w, { status: 'running' }, deps.now().toISOString(), { status: 'dispatched', attempt })) continue;
          const incident = row.cadencePolicy ? ` ${String(raw.check_at)} (owner ${row.owner})` : '';
          await fail(db, row, w, attempt, `goal not met by deadline${incident}: ${goal.why}`, deps, events);
        } else events.push({ graphId: row.graphId, window: w, event: 'goal-pending', detail: goal.why });
      } else if (raw.status === 'retry-wait') {
        await runDueRetry(raw);
      }
    }
  })().finally(() => durations.set(row.graphId, activeMs() - t0)); };
  const replayForced = !!startRate?.aging && !!deps.launchBudget && !deps.launchBudget.shedding && !options.only;
  if (replayForced) deps.deferForcedStarts = true;
  let results: PromiseSettledResult<void>[];
  if (serial) {
    results = [];
    const ahead: Promise<void>[] = [];
    for (const row of rows) {
      const entry = isolation?.get(row.graphId);
      if (entry && !spacedUntil(row.graphId) && (entry.isolated || entry.childPid !== null) && await handOffIsolated(db, row, deps, events, entry)) {
        isolated.add(row.graphId);
        continue;
      }
      const step = Promise.allSettled([stepRow(row)]).then(r => { results.push(...r); });
      if (first.includes(row.graphId)) { ahead.push(step); await Promise.race([step, aheadLimit()]); } else await step;
    }
    await Promise.all(ahead);
  } else {   // side by side, but the graphs that go first under the load brake ask for their starts before the others
    const aged: Promise<void>[] = [];
    for (const row of rows.filter(r => !replayForced && starved.has(r.graphId))) {
      const step = stepRow(row); aged.push(step); await Promise.race([step.catch(() => {}), aheadLimit()]);
    }
    const ahead = rows.filter(r => (replayForced || !starved.has(r.graphId)) && first.includes(r.graphId)).map(stepRow);
    if (ahead.length) await Promise.race([Promise.allSettled(ahead), aheadLimit()]);
    results = await Promise.allSettled([...aged, ...ahead, ...rows.filter(r => (replayForced || !starved.has(r.graphId)) && !first.includes(r.graphId)).map(stepRow)]);
  }
  if (replayForced) {
    deps.deferForcedStarts = false;
    const replay = rows.filter(r => !isolated.has(r.graphId) && deps.launchHeld?.has(r.graphId) &&
      (starved.has(r.graphId) || startRate?.capacityReserve?.includes(r.graphId)));
    replay.sort((a, b) => (starvedOldest?.get(a.graphId) ?? '\uffff').localeCompare(starvedOldest?.get(b.graphId) ?? '\uffff'));
    for (const row of replay) {
      deps.launchHeld?.delete(row.graphId); deps.putOff?.delete(row.graphId);
      results.push(...await Promise.allSettled([stepRow(row)]));
    }
  }
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (deps.putOff && serial) await countPutOff(db, rows.filter(r => !isolated.has(r.graphId)), deps, events);
  if (options.rows) { if (rejected) throw rejected.reason; return events; }
  const healthPolicy = loadTriggerHealthPolicy();
  // R&R C of 트리거 건강 (TRIGGER-OWNER = each trigger's owner) — the liaison map is the one source of who is consulted.
  const healthConsulted = (await import('../kit/liaison/index.js')).loadLiaisonMap()?.rnr.domains.get(TRIGGER_HEALTH_DOMAIN)?.C ?? null;
  let repairs = (healthPolicy.repairsPerHour ?? 0) - repairsLastHour(db, deps.now());
  const file = deps.fileFailure;
  const repair = file && healthPolicy.repairsPerHour ? (episode: Parameters<typeof file>[0]): boolean => {
    if (repairs < 1 && !healthPolicy.repairAtOnce?.includes(episode.graphId)) return false; // the rest waits: an old backlog must not flood the inbox
    repairs -= 1; file(episode); return true;
  } : undefined;
  for (const row of allowed) {
    if (deps.council?.graphs.has(row.graphId)) await councilIncident(db, row, deps, events);
    syncTriggerHealth(db, row.graphId, cardTarget(row, isGuardianHostSchedule(row) ? 'GUARDIAN' : row.owner), deps.now(), healthPolicy, deps.answerCards);
    await notifyTriggerHealth(db, row.graphId, deps.now(), healthPolicy, deps.postCard, healthConsulted, repair);
  }
  // OUTCOME-DONE-ALARMS: after the fire/goal bookkeeping, measure what each probed loop actually produced.
  if (!rejected) {
    for (const row of listTriggers(db)) {
      const probe = deps.outcomes?.[row.graphId];
      if (!probe || row.stage === 'retired' || (options.only && options.only !== row.graphId) || (!hqAllowed && triggerScope(row) === 'hq')
        || isolated.has(row.graphId)) continue; // TRIGGER-ROW-ISOLATE: an isolated row's outcome probe runs in its own `--only` process
      const t0 = Date.now();
      await outcomeStep(db, row, probe, deps, events);
      // TRIGGER-ROW-ISOLATE: the outcome probe is part of the row's own time (a slow probe earns the strike too).
      if (durations.has(row.graphId)) durations.set(row.graphId, durations.get(row.graphId)! + Date.now() - t0);
    }
  }
  if (deps.isolate) {
    try {
      const at = deps.now().toISOString();
      if (!options.only) events.push(...recordInProcessDurations(db, durations, deps.isolate.policy, at));
      else {
        // Only a pass that really ran this row (not fenced out) and finished without a rejection counts toward the release.
        const ran = rows.some(r => r.graphId === options.only);
        // A fenced pass says nothing; a failed pass breaks the fast streak (failure = not «fast»).
        const back = ran ? recordIsolatedRun(db, options.only, rejected ? Number.POSITIVE_INFINITY : activeMs() - passStarted, deps.isolate.policy, at) : null;
        if (back) events.push(back);
      }
    } catch (error) {
      events.push({ graphId: options.only ?? 'row-isolate', event: 'row-isolate-error', detail: error instanceof Error ? error.message : String(error) });
    }
  }
  if (!options.only) {
    const cap = sizePolicy()?.sizeWarn;
    const over = [...cronGroups(active)].filter(([, ids]) => cap && ids.length > cap);
    const open = db.query<{ id: string }, []>("SELECT id FROM trigger_incidents WHERE id LIKE 'cron-cap:%'").all();
    const keys = new Set(over.map(([group]) => 'cron-cap:' + group));
    for (const { id } of open) if (!keys.has(id)) await incident(db, id, null, deps.postCard);
    await incident(db, 'cron-cap', null, deps.postCard); // retire the pre-group incident key
    for (const entry of over) await incident(db, 'cron-cap:' + entry[0], 'Split oversized cron groups: ' + JSON.stringify([entry]), deps.postCard)
      .catch(error => debug.log('loops.trigger-registry', 'cap-card-failed', { error: String(error) }));
  }
  // once per ten minutes: reading 194 cron cadences costs about a second of CPU on the HQ
  if (!options.only && healthPolicy.late && deps.now().getUTCMinutes() % 10 < 2) {
    // TRIGGER-WINDOW-LATENESS: a loop the cap kept from starting is late from its own scheduled time — one card for all of them
    try {
      const lateness = readLateness(db, allowed.filter(r => r.stage === 'live').map(r => ({ graphId: r.graphId, cadenceMs: r.cron ? triggerCadenceMs(r, 0, deps.now()) : null,
        goalDeadlineMin: r.goalDeadlineMin, registeredAt: r.registeredAt })), deps.now(), healthPolicy.late);
      const open = !!db.query('SELECT 1 FROM trigger_incidents WHERE id = ?').get('late-windows');
      const body = lateIncident(lateness, healthPolicy.late, open);
      if (body) debug.log('loops.trigger-registry', 'late-windows', { ...lateness, late: lateness.late.slice(0, 20), count: lateness.late.length }, { level: 'warn' });
      await incident(db, 'late-windows', body, deps.postCard);
    } catch (error) { debug.log('loops.trigger-registry', 'late-windows-failed', { error: String(error).slice(0, 200) }); }
  }
  if (starvationCards) await starvationCards();
  await observeThinkSlots(db, deps, events);
  if (deps.launchBudget) {
    const b = deps.launchBudget.summary();
    {
      const since = new Date(deps.now().getTime() - startRate!.windowSec * 1000).toISOString();
      const holders = db.query(`SELECT graph_id, COUNT(*) AS n FROM graph_trigger_launches WHERE started_at > ?
        GROUP BY graph_id ORDER BY n DESC, graph_id LIMIT 5`).all(since) as { graph_id: string; n: number }[];
      const counts = db.query('SELECT way, COUNT(*) AS n FROM graph_trigger_launches WHERE started_at > ? GROUP BY way').all(since) as { way: string; n: number }[];
      const ways = (['gate', 'reserve', 'first', 'reflex', 'slot', 'short', 'own', 'forced'] as const) // reason: the complete launch ledger vocabulary
        .map(way => ({ way, n: counts.find(c => c.way === way)?.n ?? 0 }));
      const held = [...deps.launchHeld ?? []].map(([graph, why]) => ({ graph, why }));
      const top = holders.map(h => `${h.graph_id}×${h.n}`).join(', ');
      const detail = `started ${b.started} · window ${b.recent}/${b.max} · deferred ${b.deferred}${b.shedding ? ` · shed (load1 ${b.load1?.toFixed(1)} on ${b.ncpu} cores) · ${held.length} behind` : ''} · top 5 starts: ${top || '—'} · ways: ${ways.map(w => `${w.way}=${w.n}`).join(', ') || '—'}`;
      events.push({ graphId: options.only ?? 'launch-cap', event: 'launch-cap', detail });
      debug.log('loops.trigger-registry', 'launch-cap', { ...b, ways, holders, held: held.length, heldSample: held.slice(0, 40), only: options.only ?? null }, { level: b.shedding ? 'warn' : 'info' });
    }
  }
  if (rejected) throw rejected.reason;
  debug.log('loops.trigger-registry', 'tick', { events: events.length, kinds: events.map(e => e.event) });
  return events;
}
