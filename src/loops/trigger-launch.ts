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
import { spawnTick } from './tick-process.js';
import type { Database } from 'bun:sqlite';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { withOpsValuesText } from '../kit/ops-values/reader.js';
import { graphDigest, resultFingerprint, warnMemo } from './trigger-memo.js';
import { stableTriggerFile } from './trigger-install-paths.js';

export type LaunchStatus = 'running' | 'done' | 'failed' | 'killed' | 'lost';

export type LaunchWay = 'gate' | 'reserve' | 'first' | 'reflex' | 'slot' | 'short' | 'own' | 'forced';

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
  way?: LaunchWay;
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
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'memo_liveness'").get()) {
    try { db.exec('ALTER TABLE graph_trigger_launches ADD COLUMN memo_liveness TEXT'); }
    catch (error) {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'memo_liveness'").get()) throw error;
    }
  }
  if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'way'").get()) {
    try { db.exec("ALTER TABLE graph_trigger_launches ADD COLUMN way TEXT NOT NULL DEFAULT 'gate'"); }
    catch (error) {
      if (!db.query("SELECT 1 FROM pragma_table_info('graph_trigger_launches') WHERE name = 'way'").get()) throw error;
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_graph ON graph_trigger_launches (graph_id, status)');
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_recent ON graph_trigger_launches (graph_id, started_at)');
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_memo ON graph_trigger_launches (graph_id, started_at) WHERE ended_at IS NOT NULL');
  // TRIGGER-TICK-BY-INDEX: the last launched window of a trigger, and the launches of the last minutes, without a walk through all of them.
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_window ON graph_trigger_launches (graph_id, window)');
  db.exec('CREATE INDEX IF NOT EXISTS graph_trigger_launches_started ON graph_trigger_launches (started_at)');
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
    error: (r.error as string | null) ?? null, inputJson: String(r.input_json), way: r.way as LaunchWay };
}

/** The launch key: one launch per (trigger, window, attempt) — a second tick racing the same claim inserts nothing. */
export const launchKeyOf = (graphId: string, window: string, attempt: number): string => `${graphId}@${window}#${attempt}`;

/** Idempotent claim of one launch. False = this (trigger, window, attempt) was already launched. */
export function claimLaunch(db: Database, row: Omit<LaunchRow, 'pid' | 'pidStartedAt' | 'status' | 'endedAt' | 'error'>, memoLiveness: string | null = null): boolean {
  ensureLaunchTable(db);
  const graphHash = graphDigest(row.graphPath);
  const graphMtime = statSync(row.graphPath, { throwIfNoEntry: false })?.mtimeMs ?? null;
  return db.query(`INSERT OR IGNORE INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, input_json, graph_hash, graph_mtime, memo_liveness, way)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`).run(row.runId, row.graphId, row.window, row.attempt, row.launchKey, row.graphPath, row.startedAt,
    Math.round(row.timeoutSec), row.inputJson, graphHash, graphMtime, memoLiveness, row.way ?? 'gate').changes === 1;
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
/**
 * TRIGGER-SUPERVISOR-RESERVED-SLOTS (12-09 08:2x · train-manager 2 h without a tick while hq_max 12 stayed full of ordinary
 * runs): supervisor loops own slots outside the shared cap, and a supervisor deferred past `lagMin` sheds the newest ordinary
 * runs (exact pid ⊕ start time) and cards `cardTo`. Absent block = no reservation (tests and old packs keep the shared cap only).
 */
export interface SupervisorReserve {
  slotsRange?: readonly [number, number];
  slots: number; graphs: readonly string[]; lagMin: number; shedMax: number; cardTo: string;
  /** SUPERVISOR-RESERVE-DERIVED (OP 12-09 19:0x KST): agent.yaml `authority:` values whose loop agents join the reserve by their
   *  wake.registered_as trigger — membership follows the definition, not a hand list (empty = the listed graphs only). */
  deriveAuthority?: readonly string[];
  /** SUPERVISOR-RESERVE-RESHAPE (OP 12-11 · 대표 16:5x): the KPI inputs of a derived supervisor — the graphs its `supervises:` names for
   *  a KPI it declares in its own `kpis:`. `primary` = an input of a `tier: primary` KPI joins the reserve; every other own-KPI input
   *  goes first in line in the ordinary share (`inputs`). Absent = ticks and the listed graphs only. */
  deriveKpiInputs?: 'primary';
  /** SUPERVISOR-RESERVE-RESHAPE: the KPI inputs that are not members (and the members classed out as a batch) — ordinary share,
   *  ordered right after the reserve in a pass (the 12-11 replay: all 60 inputs in the reserve → supervisor ticks 44–64 %). */
  inputs?: readonly string[];
  /** SUPERVISOR-RESERVE-RESHAPE: a member whose run cap (runTimeoutSec — per_graph or its goal deadline) is above this is a batch:
   *  it runs in the ordinary share under that cap and never holds the reserve (nor sheds for it). Absent = no batch rule. */
  batchOverSec?: number;
  /** Why a candidate was kept out (graph → `batch · cap 7200s > 1800s` | `reflex lane`) — read-only, for the roll-up and the scenes. */
  excluded?: Readonly<Record<string, string>>;
  /** TRIGGER-RESERVE-CARVE (OP 11:0x KST · HQ load 60–70): `carve` (default) = the reserve is cut out of hq_max — total open never
   *  exceeds hq_max, ordinary runs fit in hq_max − slots, reserved graphs take any free slot · `additive` = the #44519 meaning
   *  (reserve on top of hq_max · total ≤ hq_max + slots) · `partition` (SUPERVISOR-RESERVE-RESHAPE) = two fixed shares that never
   *  borrow: reserved first attempts ≤ slots, everything else ≤ hq_max − slots (and the start gate splits the same way) — under
   *  carve the 29 members took all 12 slots (p90 12 · 12-11 02:54–03:38Z ordinary open mean 1.2) and the ordinary floor was 0. */
  mode?: 'carve' | 'additive' | 'partition';
  landingCritical?: { graphs: readonly string[]; slotsRange: readonly [number, number]; slots: number };
  /** RESERVE-MEMBER-PRIORITY (OP 12-17 10:1x KST · 0.4.18 P0): members ranked last inside the reserve — such a member takes a reserve
   *  slot only while `keepFree` slots stay free for the other members, so it never overtakes a waiting supervisor for the last slots
   *  (12-17: the spot door joined the 11 slots · a 10/11 reserve let it take the 11th ahead of land-graph · judge-butler). Absent = one rank. */
  yieldLast?: { graphs: readonly string[]; keepFree: number };
}
type TriggerKnobNotice =
  | { event: 'trigger-knob-clamped'; knob: string; requested: number; effective: number }
  | { event: 'trigger-knob-read-failed'; level: 'warn'; error: string };

export interface RunTimeoutPolicy {
  perGraphRange?: readonly [number, number];
  knobNotices?: readonly TriggerKnobNotice[];
  defaultSec: number; perGraph: Readonly<Record<string, number>>; lagWarnSec: number; deferSec: number; hqMax: number;
  reserve?: SupervisorReserve;
  /** TWO-TIER-CLOCK-REFLEX-THINK: the reflex lane (absent = every trigger is a think run · old packs and sims keep one pool). */
  reflex?: ReflexLane;
  /** TRIGGER-LAUNCH-CAP: new runs this host may start per minute ⊕ the load shed (absent = unbounded · old packs and sims). */
  startRate?: StartRatePolicy;
}

/**
 * TRIGGER-LAUNCH-CAP (P0 · LAND-REPAIR-44359 · 대표 12-08 21:4x «본부 부하 외부로 추출»): hq_max bounds the runs OPEN at once, not how
 * many detached `eln loop trigger run-launch` children (a full bun CLI boot each) start — short runs refill their slots every tick.
 * 12-11 08:59 KST mshq (18 cores · load1 52): 30 distinct trigger children started inside 60 s while ~16 were open. `max` = launch
 * rows started in the window on this registry (every process that ticks it — full pass · `--only` own-process passes · emit
 * ticks — counts the same rows, checked inside the claim's write transaction); host load1 ÷ ncpu over `shed.load1_per_core` →
 * `shed.max`. A refused start is deferred to the next tick without spending its attempt (the hq_max path).
 */
export interface StartRatePolicy {
  /** the window the starts are counted over (policy: start_rate.window_sec) */
  windowSec: number;
  pacing?: { gapMs: number; untilMs: number; leaseMs: number };
  max: number;
  /** Starts of the minute only supervisor-reserve graphs may take (carved inside max — like hq_max's reserve carve): ordinary
   *  starts, own-process children and emit ticks stop at max − this, so they can never starve a supervisor; total ≤ max. */
  supervisorMax?: number;
  /** SUPERVISOR-RESERVE-RESHAPE (set from supervisor_reserve.mode: partition): the reserve's starts stop at supervisorMax too, so the
   *  reserve-first pass order can no longer take the whole minute (12-10→11: 15,317 «max − supervisor_max reached» ordinary defers). */
  partition?: boolean;
  shed?: { load1PerCore: number; max: number;
    /** SHED-KEEPS-ITS-ORDER: while the brake is on these go first and may use any free start; what checks and counts comes behind them. */
    first?: readonly string[]; own?: { graphs: readonly string[]; max: number } };
  /** TRIGGER-ORDINARY-SHARE-STARVATION (policy: start_rate.ordinary_aging · absent = the old order — inputs first, then oldest). */
  aging?: OrdinaryAging;
  /** First attempts that can use the reserve or spare start capacity without taking supervisor open-run slots. */
  capacityReserve?: readonly string[];
  /** TRIGGER-START-RATE-DEFERS-GATE-DESK: first attempts that take the supervisor start share ahead of the other
   *  supervisors (desk · train). They do not grow the share — the rest of the supervisors stop earlier so these still fit. */
  priorityReserve?: readonly string[];
  groups?: GroupBudget;
}

export interface GroupBudget {
  defaultBudget: number;
  perGroup: Record<string, number>;
  range: [number, number];
  sizeWarn: number;
  /** TRIGGER-GROUP-SPLIT: supervisor → ordered [list name, graph id globs]. A list is counted against size_warn on its own. */
  subgroups: Record<string, Array<[string, string[]]>>;
}

import { startGroup } from './trigger-accountability.js';
export const triggerGroupOf = startGroup;

/**
 * TRIGGER-GROUP-SPLIT: the list a trigger is counted in. A supervisor with many triggers has named lists in the policy
 * (`group_budget.subgroups`); the start budget stays the supervisor's own (triggerGroupOf), so a split adds no HQ load.
 */
export function sizeGroupOf(g: Pick<GroupBudget, 'subgroups'> | undefined, row: Parameters<typeof startGroup>[0] & { graphId: string }): string {
  const group = startGroup(row);
  for (const [name, globs] of g?.subgroups?.[group] ?? []) if (globs.some(glob => new Bun.Glob(glob).match(row.graphId))) return `${group}/${name}`;
  return group;
}

export function groupBudgetOf(g: GroupBudget, group: string): number {
  return Math.min(g.range[1], Math.max(g.range[0], g.perGroup[group.toUpperCase()] ?? g.defaultBudget));
}

const ANY_GROUP = '*';

export function ensureGroupStartTable(db: Database): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_trigger_group_starts'").get()) return;
  ensureLaunchTable(db);
  // Seed unknown pre-upgrade launches against every group once, atomically.
  // reflex starts included, so the window open at the switch can only be over-counted (the stricter side, one window at most).
  const seed = (): void => {
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_trigger_group_starts'").get()) return;
    db.run(`CREATE TABLE graph_trigger_group_starts (run_id TEXT PRIMARY KEY, grp TEXT NOT NULL, started_at TEXT NOT NULL)`);
    db.query(`INSERT OR IGNORE INTO graph_trigger_group_starts (run_id, grp, started_at)
        SELECT run_id, ?, started_at FROM graph_trigger_launches`)
      .run(ANY_GROUP);
  };
  if (db.inTransaction) seed(); else db.transaction(seed).immediate();
}

export function recentGroupStarts(db: Database, nowMs: number, windowSec: number, group: string): number {
  ensureGroupStartTable(db);
  return (db.query('SELECT COUNT(*) AS n FROM graph_trigger_group_starts WHERE grp IN (?, ?) AND started_at > ?').get(group, ANY_GROUP, new Date(nowMs - windowSec * 1000).toISOString()) as { n: number }).n;
}

export function recordGroupStart(db: Database, runId: string, group: string, at: string): void {
  ensureGroupStartTable(db);
  db.query('INSERT OR IGNORE INTO graph_trigger_group_starts (run_id, grp, started_at) VALUES (?, ?, ?)').run(runId, group, at);
  db.query('DELETE FROM graph_trigger_group_starts WHERE started_at < ?').run(new Date(Date.parse(at) - 86_400_000).toISOString());
}

export function dropGroupStart(db: Database, runId: string): void {
  ensureGroupStartTable(db);
  db.query('DELETE FROM graph_trigger_group_starts WHERE run_id = ?').run(runId);
}

export interface TriggerGroupRow { group: string; owners: string[]; count: number; running: number; waiting: number; failed: number; budget: number | null; oversized: boolean }

export function triggerGroupSummary(rows: readonly { graphId: string; group?: string; owner: string; supervisor?: string; condition?: unknown; stage: string; lastStatus: string | null }[], groups?: GroupBudget): TriggerGroupRow[] {
  const by = new Map<string, TriggerGroupRow>();
  for (const r of rows) {
    if (r.stage === 'retired' || r.condition) continue;
    const g = sizeGroupOf(groups, r);
    const row = by.get(g) ?? { group: g, owners: [], count: 0, running: 0, waiting: 0, failed: 0, budget: groups ? groupBudgetOf(groups, triggerGroupOf(r)) : null, oversized: false };
    if (!row.owners.includes(r.owner)) row.owners.push(r.owner);
    row.count++;
    if (r.lastStatus === 'running') row.running++;
    else if (r.lastStatus === 'retry-wait') row.waiting++;
    else if (r.lastStatus === 'exception') row.failed++;
    by.set(g, row);
  }
  const out = [...by.values()];
  for (const row of out) { row.owners.sort(); row.oversized = !!groups && row.count > groups.sizeWarn; }
  return out.sort((a, b) => b.count - a.count || a.group.localeCompare(b.group));
}

/**
 * TRIGGER-ORDINARY-SHARE-STARVATION (OP 12-12 05:0x KST · P0): the ordinary share (max − supervisor_max = 6 a minute) was taken every
 * pass by the supervisors' KPI inputs (first in line · 55 graphs, many on a 1–2 min cadence) — a cap-deferred window spends no attempt
 * and coalesces into the next, so nothing ever aged: ~55 ordinary triggers (survival backup t1/t2/daily/prune · rail-regular · pr-triage
 * · op-hourly-retro · autopsy …) had no start from 12-11 02:38–17:44Z on. Aging puts the starved ahead of the inputs; a trigger still
 * refused K windows in a row gets one start over the share (bounded per tick).
 */
export interface OrdinaryAging {
  /** last start older than this × the trigger's own cadence → first in the ordinary line */
  cadenceFactor: number;
  /** a cap-deferred window waiting longer than this → first in the ordinary line (a daily window must not wait 3 days) */
  waitMaxMin: number;
  /** cadence of a condition trigger without a max_wait fire (its own clock is unknown) */
  conditionCadenceMin: number;
  /** consecutive cap-deferred windows since the last start → one start over the share */
  starvedAfter: number;
  /** such forced starts per start_rate window, counted on the shared ledger by every process that ticks the registry (the burst bound —
   *  load1 52 / 30 starts in 60 s was the start_rate cause) */
  forceMax: number;
}

/** One tick's view of the start rate. `recent()` = launch rows started inside the window now (the shared count).
 *  `recentPriority()` = first attempts of priority_reserve graphs only — they do not consume the non-priority share. */
export interface StartRateGate {
  readonly max: number;
  readonly shedding: boolean;
  /** null = room for one more start. Capacity first attempts can use any free start under the active cap.
   *  `priority` = a desk/train first attempt: it takes the supervisor share ahead of the other supervisors. */
  admit(supervisor?: boolean, capacity?: boolean, priority?: boolean): string | null;
  /** One start claimed by this tick (summary only — the shared count is the ledger). */
  take(): void;
  summary(): { max: number; shedding: boolean; started: number; deferred: number; recent: number; load1: number | null; ncpu: number };
}

/** Pure: the start gate of one tick from the policy, the host load and the shared recent-start count (load1 null = no shed). */
export function startRateGate(policy: StartRatePolicy, load: { load1: number | null; ncpu: number }, recent: () => number,
  recentReserved: () => number = () => 0, recentPriority: () => number = () => 0,
  recentForced: () => number = () => 0): StartRateGate {
  const ncpu = Math.max(1, Math.floor(load.ncpu));
  const shedding = !!policy.shed && load.load1 !== null && Number.isFinite(load.load1) && load.load1 / ncpu > policy.shed.load1PerCore;
  const max = shedding ? policy.shed!.max : policy.max;
  let started = 0; let deferred = 0;
  return {
    max, shedding,
    admit: (supervisor = false, capacity = false, priority = false) => {
      const n = recent();
      if (capacity) {
        if (n < max) return null;
        deferred++;
        return `run_concurrency.start_rate.${shedding ? 'shed.' : ''}max=${max} reached (${n} started in the window)`;
      }
      const carve = Math.min(policy.supervisorMax ?? 0, max - 1);
      // Desk and train first attempts keep this many of the supervisor starts. The share does not grow.
      // A priority start already in the window is counted in `p`, not in the non-priority share, so the seats
      // left after those starts stay open for the other supervisors (carve 5, priority 3 → 2 remain).
      const keep = !policy.priorityReserve?.length ? 0 : Math.min(policy.priorityReserve.length, Math.max(0, carve - 1));
      if (policy.partition && carve) {
        // Reserved starts beyond the carve use the ordinary share, including capacity starts that borrow from it.
        // Capacity and priority starts are not the non-priority supervisor share.
        const r = recentReserved();
        const p = Math.min(recentPriority(), keep);
        const nonPriority = Math.max(0, r - p);
        const own = supervisor ? (priority ? (carve === 1 ? r : p) : nonPriority) : n - Math.min(r, carve);
        const cap = supervisor ? (priority ? (carve === 1 ? 1 : keep) : carve - keep) : max - carve;
        // Ordered shedding enforces the total. Capacity borrowing also respects it, except after an aging override.
        const totalBound = (shedding && !!policy.shed!.first?.length) || (!!policy.capacityReserve?.length && recentForced() === 0);
        if (own < cap && (!totalBound || n < max)) return null;
        deferred++;
        // The total refused it, not its share: say so (12-26: land-graph read «0 started» while the total was full).
        const share = supervisor
          ? (keep ? `supervisor_max=${carve} − priority_reserve ${keep}` : `supervisor_max=${carve} (reserve share)`)
          : `max=${max} − supervisor_max ${carve}`;
        const what = own < cap ? `total max=${max} is full, though the share ${share} is not:` : share;
        return `run_concurrency.start_rate.${what} reached (${own} started in the window · ${n} in all${shedding ? ` · shed: load1 ${load.load1!.toFixed(1)} on ${ncpu} cores > ${policy.shed!.load1PerCore}/core` : ''})`;
      }
      const limit = supervisor ? max : max - carve;
      if (n < limit) return null;
      deferred++;
      const what = supervisor || !carve ? `max=${max}` : `max=${max} − supervisor_max ${carve}`;
      return `run_concurrency.start_rate.${what} reached (${n} started in the window${shedding ? ` · shed: load1 ${load.load1!.toFixed(1)} on ${ncpu} cores > ${policy.shed!.load1PerCore}/core` : ''})`;
    },
    take: () => { started++; },
    summary: () => ({ max, shedding, started, deferred, recent: recent(), load1: load.load1, ncpu }),
  };
}

/** TRIGGER-ORDINARY-SHARE-STARVATION: cap-deferred windows of one trigger after its last launched window (coalesced ⊕ waiting). */
export function capDeferredSinceLastStart(db: Database, graphId: string): number {
  ensureLaunchTable(db);
  return (db.query(`SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?
      AND window > COALESCE((SELECT MAX(window) FROM graph_trigger_launches WHERE graph_id = ?), '')
      AND ((status = 'stale-skipped' AND error LIKE 'coalesced: cap-deferred%') OR (status = 'retry-wait' AND error LIKE 'deferred: run_concurrency%'))`)
    .get(graphId, graphId) as { n: number }).n;
}

/**
 * TRIGGER-ORDINARY-SHARE-STARVATION: per trigger, its first window refused by the cap since its last launched window — waiting or
 * already coalesced into a newer one (a 2-min cron's wait must not reset each time its window coalesces).
 */
export function oldestCapDeferredWindows(db: Database): Map<string, string> {
  ensureLaunchTable(db);
  // trigger by trigger, so only the fires after its last launch are read
  const rows = db.query(`SELECT * FROM (SELECT g.graph_id, (SELECT MIN(f.window) FROM graph_trigger_fires f WHERE f.graph_id = g.graph_id
        AND f.window > COALESCE((SELECT MAX(l.window) FROM graph_trigger_launches l WHERE l.graph_id = g.graph_id), '')
        AND ((f.status = 'retry-wait' AND f.error LIKE 'deferred: run_concurrency%') OR (f.status = 'stale-skipped' AND f.error LIKE 'coalesced: cap-deferred%'))) AS w
      FROM (SELECT DISTINCT graph_id FROM graph_trigger_fires) g) WHERE w IS NOT NULL ORDER BY graph_id`).all() as { graph_id: string; w: string }[];
  return new Map(rows.map(r => [r.graph_id, r.w]));
}

function ensureForcedTable(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS graph_trigger_forced_starts (run_id TEXT PRIMARY KEY, graph_id TEXT NOT NULL, started_at TEXT NOT NULL)`);
}

/** TRIGGER-ORDINARY-SHARE-STARVATION C3: forced starts inside the window — the shared count every ticking process reads. */
export function recentForcedStarts(db: Database, nowMs: number, windowSec: number): number {
  ensureForcedTable(db);
  return (db.query('SELECT COUNT(*) AS n FROM graph_trigger_forced_starts WHERE started_at > ?').get(new Date(nowMs - windowSec * 1000).toISOString()) as { n: number }).n;
}

/** A forced start whose spawn failed gives its place back (the bound counts real starts). */
export function dropForcedStart(db: Database, runId: string): void {
  ensureForcedTable(db);
  db.query('DELETE FROM graph_trigger_forced_starts WHERE run_id = ?').run(runId);
}

/** One forced start, written in the same transaction as its launch claim (rows older than a day are pruned here). */
export function recordForcedStart(db: Database, runId: string, graphId: string, at: string): void {
  ensureForcedTable(db);
  db.query('INSERT OR IGNORE INTO graph_trigger_forced_starts (run_id, graph_id, started_at) VALUES (?, ?, ?)').run(runId, graphId, at);
  db.query('DELETE FROM graph_trigger_forced_starts WHERE started_at < ?').run(new Date(Date.parse(at) - 86_400_000).toISOString());
}

/**
 * TRIGGER-ORDINARY-SHARE-STARVATION — pure: is this trigger starved (aged)? Its last start is older than cadence_factor × its cadence
 * (never started = aged), or one of its windows has waited on the cap longer than wait_max_min. `cadenceMs` null = unknown cadence.
 */
export function ordinaryAged(aging: OrdinaryAging, nowMs: number, lastStart: string | undefined, cadenceMs: number | null, oldestDeferred: string | undefined): boolean {
  if (oldestDeferred && nowMs - Date.parse(oldestDeferred) > aging.waitMaxMin * 60_000) return true;
  if (cadenceMs === null) return false;
  if (!lastStart) return true;
  return nowMs - Date.parse(lastStart) > aging.cadenceFactor * cadenceMs;
}

/** The starts that count in the shared gate. Its shares divide these same rows, so each start is counted once: a graph's first attempt in
 *  the supervisor or priority share it belongs to, however it came in (`first` and `forced` too), and everything else in the ordinary one. */
const SHARED_START = "way NOT IN ('reflex', 'slot', 'short', 'own')";

/** Launch rows started inside the window ending at `nowMs` (the start-rate ledger). */
export function recentLaunchStarts(db: Database, nowMs: number, windowSec: number): number {
  ensureLaunchTable(db);
  const since = new Date(nowMs - windowSec * 1000).toISOString();
  return (db.query(`SELECT COUNT(*) AS n FROM graph_trigger_launches WHERE started_at > ? AND ${SHARED_START}`).get(since) as { n: number }).n;
}

/** SUPERVISOR-RESERVE-RESHAPE: the reserve's share of those starts — first attempts of reserve graphs (a retry is ordinary). */
export function recentReservedStarts(db: Database, nowMs: number, windowSec: number, reserved: ReadonlySet<string>): number {
  return recentFirstAttempts(db, nowMs, windowSec, reserved);
}

/** First attempts of priority_reserve graphs. They fill the priority share, not the seats left for the other supervisors. */
export function recentPriorityStarts(db: Database, nowMs: number, windowSec: number, priority: ReadonlySet<string>): number {
  return recentFirstAttempts(db, nowMs, windowSec, priority);
}

function recentFirstAttempts(db: Database, nowMs: number, windowSec: number, ids: ReadonlySet<string>): number {
  if (!ids.size) return 0;
  ensureLaunchTable(db);
  const since = new Date(nowMs - windowSec * 1000).toISOString();
  let n = 0;
  // `+graph_id`: grouping by the bare column makes SQLite walk every launch in (graph_id, …) order instead of the few of the window
  for (const r of db.query(`SELECT graph_id, COUNT(*) AS n FROM graph_trigger_launches WHERE started_at > ? AND attempt <= 1 AND ${SHARED_START} GROUP BY +graph_id`).all(since) as { graph_id: string; n: number }[]) {
    if (ids.has(r.graph_id)) n += r.n;
  }
  return n;
}

function parseStartRate(raw: unknown): StartRatePolicy | undefined {
  if (raw === undefined) return undefined;
  const fail = (key: string, what: string): never => { throw new Error(`trigger-registry policy: run_concurrency.start_rate${key ? `.${key}` : ''} must be ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('', 'a map');
  const r = raw as Record<string, unknown>;
  const int = (v: unknown, key: string): number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(key, 'a positive integer');
  const windowSec = int(r.window_sec, 'window_sec');
  const pace = r.spacing_sec === undefined && r.pace_until_sec === undefined && r.start_lease_sec === undefined ? {} : {
    pacing: { gapMs: int(r.spacing_sec, 'spacing_sec') * 1000, untilMs: int(r.pace_until_sec, 'pace_until_sec') * 1000,
      leaseMs: (r.start_lease_sec === undefined ? windowSec / 2 : int(r.start_lease_sec, 'start_lease_sec')) * 1000 },
  };
  if (pace.pacing && pace.pacing.untilMs >= windowSec * 1000) fail('pace_until_sec', 'less than window_sec');
  const max = int(r.max, 'max');
  const supervisorMax = r.supervisor_max === undefined ? undefined : int(r.supervisor_max, 'supervisor_max');
  if (supervisorMax !== undefined && supervisorMax >= max) fail('supervisor_max', `< start_rate.max (${max})`);
  const carve = supervisorMax !== undefined ? { supervisorMax } : {};
  const aging = parseOrdinaryAging(r.ordinary_aging);
  const withAging = aging ? { aging } : {};
  const graphs = r.capacity_reserve;
  if (graphs !== undefined && (!Array.isArray(graphs) || !graphs.every(id => typeof id === 'string' && id.trim()))) {
    fail('capacity_reserve', 'a list of graph ids');
  }
  const capacityReserve = Array.isArray(graphs) ? { capacityReserve: graphs as string[] } : {};
  const priority = r.priority_reserve;
  if (priority !== undefined && (!Array.isArray(priority) || !priority.every(id => typeof id === 'string' && id.trim()))) {
    fail('priority_reserve', 'a list of graph ids');
  }
  const priorityReserve = Array.isArray(priority) ? { priorityReserve: priority as string[] } : {};
  const g = parseGroupBudget(r.group_budget, max - (supervisorMax ?? 0));
  const groups = g ? { groups: g } : {};
  if (r.shed === undefined) return { windowSec, max, ...pace, ...carve, ...withAging, ...capacityReserve, ...priorityReserve, ...groups };
  if (!r.shed || typeof r.shed !== 'object' || Array.isArray(r.shed)) fail('shed', 'a map');
  const sh = r.shed as Record<string, unknown>;
  const perCore = typeof sh.load1_per_core === 'number' && Number.isFinite(sh.load1_per_core) && sh.load1_per_core > 0 ? sh.load1_per_core : fail('shed.load1_per_core', 'a positive number');
  const shedPerMin = int(sh.max, 'shed.max');
  if (shedPerMin > max) fail('shed.max', `≤ start_rate.max (${max})`);
  const first = sh.first;
  if (first !== undefined && (!Array.isArray(first) || !first.every(id => typeof id === 'string' && id.trim()))) fail('shed.first', 'a list of graph ids');
  let own: { graphs: string[]; max: number } | undefined;
  if (sh.own !== undefined) {
    if (!sh.own || typeof sh.own !== 'object' || Array.isArray(sh.own)) fail('shed.own', 'a map');
    const o = sh.own as Record<string, unknown>;
    if (Object.keys(o).some(k => k !== 'graphs' && k !== 'max')) fail('shed.own', 'a map with graphs and max');
    if (!Array.isArray(o.graphs) || !o.graphs.length || !o.graphs.every(id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(id))) fail('shed.own.graphs', 'a list of graph ids');
    own = { graphs: o.graphs as string[], max: int(o.max, 'shed.own.max') };
  }
  return { windowSec, max, ...pace, ...carve, shed: { load1PerCore: perCore, max: shedPerMin, ...(Array.isArray(first) ? { first: first as string[] } : {}), ...(own ? { own } : {}) }, ...withAging, ...capacityReserve, ...priorityReserve, ...groups };
}

function parseGroupBudget(raw: unknown, ordinaryShare: number): GroupBudget | undefined {
  if (raw === undefined) return undefined;
  const fail = (key: string, what: string): never => { throw new Error(`trigger-registry policy: run_concurrency.start_rate.group_budget${key ? `.${key}` : ''} must be ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('', 'a map');
  const r = raw as Record<string, unknown>;
  const int = (v: unknown, key: string): number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(key, 'a positive integer');
  const range = r.range;
  if (!Array.isArray(range) || range.length !== 2 || !range.every(n => Number.isSafeInteger(n) && n > 0) || range[0] > range[1]) fail('range', 'an ordered pair of positive integers');
  const [lo, hi] = range as [number, number];
  const inRange = (v: number, key: string): number => v >= lo && v <= hi ? v : fail(key, `inside range [${lo}, ${hi}]`);
  const defaultBudget = inRange(int(r.default, 'default'), 'default');
  // a group budget at or over the ordinary share is no group axis at all — one group could still take the whole share
  if (hi >= ordinaryShare) fail('range', `< the ordinary share (start_rate.max − supervisor_max = ${ordinaryShare})`);
  const per = r.per_group ?? {};
  if (!per || typeof per !== 'object' || Array.isArray(per)) fail('per_group', 'a map of group → budget');
  const perGroup: Record<string, number> = {};
  for (const [k, v] of Object.entries(per as Record<string, unknown>)) perGroup[k.trim().toUpperCase()] = inRange(int(v, `per_group.${k}`), `per_group.${k}`);
  const subgroups: GroupBudget['subgroups'] = {};
  const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (r.subgroups !== undefined && !isMap(r.subgroups)) fail('subgroups', 'a map of supervisor → list → graph id globs');
  for (const [k, lists] of Object.entries((r.subgroups ?? {}) as Record<string, unknown>)) {
    if (!isMap(lists)) fail(`subgroups.${k}`, 'a map of list → graph id globs');
    subgroups[k.trim().toUpperCase()] = Object.entries(lists as Record<string, unknown>).map(([name, globs]) =>
      Array.isArray(globs) && globs.length && globs.every(x => typeof x === 'string' && x) ? [name, globs as string[]] : fail(`subgroups.${k}.${name}`, 'a list of graph id globs'));
  }
  return { defaultBudget, perGroup, range: [lo, hi], sizeWarn: int(r.size_warn, 'size_warn'), subgroups };
}

function parseOrdinaryAging(raw: unknown): OrdinaryAging | undefined {
  if (raw === undefined) return undefined;
  const fail = (key: string, what: string): never => { throw new Error(`trigger-registry policy: run_concurrency.start_rate.ordinary_aging${key ? `.${key}` : ''} must be ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('', 'a map');
  const r = raw as Record<string, unknown>;
  const pos = (key: string): number => { const v = r[key]; return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fail(key, 'a positive number'); };
  const int = (key: string): number => { const v = pos(key); return Number.isSafeInteger(v) ? v : fail(key, 'a positive integer'); };
  return { cadenceFactor: pos('cadence_factor'), waitMaxMin: pos('wait_max_min'), conditionCadenceMin: pos('condition_cadence_min'),
    starvedAfter: int('starved_after'), forceMax: int('force_max') };
}


/**
 * TWO-TIER-CLOCK-REFLEX-THINK (대표 12-09 19:2x «클록을 2단계로»): the reflex/sense clock's own lane. A `loop.lane: reflex` trigger
 * (deterministic · LLM 0) admits against `max` only — never hq_max, never the supervisor reserve — and its run is capped at
 * `runTimeoutSec` whatever its goal deadline says (a reflex that needs more is a think job).
 */
export interface ReflexLane {
  max: number; runTimeoutSec: number;
  /** Measured exceptions to `runTimeoutSec`: a deterministic IO body the lane limit would cut after its work succeeded. */
  perGraph?: Readonly<Record<string, number>>;
  /** GATE-DESK-DISPATCH-STARVED (12-11 · OP P0): true = a reflex launch is not admitted against run_concurrency.start_rate — the lane is
   *  already bounded by `max` open runs ⊕ `runTimeoutSec`, and in the start-rate's ordinary share (max − supervisor_max) it queued
   *  behind every supervisor-reserve start of the same pass (12-11 02:56Z→03:40Z: gate-desk 22 windows in a row «start_rate.max=12 −
   *  supervisor_max 4 reached» · 0 desk passes · test-run queue 40 with 0 running). Its launch row still counts in the shared start
   *  ledger (honest boot count). Absent = false (counted, the #45212 meaning). */
  startRateExempt?: boolean;
}

/** The two clocks' lanes: `reflex` (sense · cheap) or `think` (deliberate · hq_max). */
export type TriggerLane = 'reflex' | 'think';

/** One open launch as admission sees it: only slot holders (a live runner or a PID-less reservation) are passed in. */
export interface SlotHolder { graphId: string; live: boolean; lane?: TriggerLane; /** TRIGGER-RETRY-NO-RESLOT: attempt > 1 holds an ordinary share, not the supervisor reserve. */ attempt?: number }

/**
 * TWO-TIER-CLOCK-REFLEX-THINK admission: a reflex run counts reflex holders against `reflex.max`; a think run is judged by
 * `admitLaunch` over the think holders only (a reflex run never takes a think slot, so a cap full of LLM turns cannot
 * starve the sensors, and a burst of sensors cannot starve a supervisor). No reflex block = one pool, as before.
 */
export function admitLaneLaunch(policy: Pick<RunTimeoutPolicy, 'hqMax' | 'reserve' | 'reflex'>, graphId: string, lane: TriggerLane,
  holders: readonly SlotHolder[], attempt = 1): { ok: true } | { ok: false; why: string } {
  if (!policy.reflex) return admitLaunch(policy, graphId, holders, attempt);
  const reflexHolders = holders.filter(h => h.lane === 'reflex');
  if (lane === 'reflex') {
    if (reflexHolders.length < policy.reflex.max) return { ok: true };
    const live = reflexHolders.filter(h => h.live).length;
    return { ok: false, why: `run_concurrency.reflex_lane.max=${policy.reflex.max} reached (live=${live}, pending=${reflexHolders.length - live})` };
  }
  return admitLaunch(policy, graphId, holders.filter(h => h.lane !== 'reflex'), attempt);
}

/** RESERVE-MEMBER-PRIORITY: the reserve slots a last-ranked member leaves free for the others (0 = not ranked last). */
const yieldFree = (reserve: SupervisorReserve | undefined, graphId: string): number =>
  reserve?.yieldLast?.graphs.includes(graphId) ? reserve.yieldLast.keepFree : 0;

/** Pure admission. In partition mode the landing share comes out of the non-supervisor share inside hq_max. */
export function admitLaunch(policy: Pick<RunTimeoutPolicy, 'hqMax' | 'reserve'>, graphId: string, holders: readonly SlotHolder[],
  attempt = 1): { ok: true } | { ok: false; why: string } {
  const reserved = new Set(policy.reserve?.graphs ?? []);
  const slots = policy.reserve?.slots ?? 0;
  // TRIGGER-RETRY-NO-RESLOT: a retry of a reserved graph (attempt > 1) is an ordinary holder. The first attempt of the window
  // still takes the reserve. A holder with no attempt recorded is a first attempt (existing callers and tests).
  const holdsReserve = (h: SlotHolder): boolean => reserved.has(h.graphId) && (h.attempt ?? 1) <= 1;
  const wantsReserve = reserved.has(graphId) && attempt <= 1;
  const landing = policy.reserve?.landingCritical;
  let live = 0; let pending = 0; let sup = 0; let critical = 0;
  for (const h of holders) {
    if (h.live) live++; else pending++;
    if (holdsReserve(h)) sup++;
    else if (landing?.graphs.includes(h.graphId) && (h.attempt ?? 1) <= 1) critical++;
  }
  const ordinary = holders.length - sup;
  if (policy.reserve && policy.reserve.mode === 'partition') {
    const keep = Math.min(slots, policy.hqMax - 1);
    const nonSupervisorMax = policy.hqMax - keep;
    const landingSlots = Math.min(landing?.slots ?? 0, nonSupervisorMax - 1);
    if (landingSlots > 0 && holders.length >= policy.hqMax) {
      return { ok: false, why: `run_concurrency.hq_max=${policy.hqMax} reached (live=${live}, pending=${pending})` };
    }
    if (wantsReserve) {
      const room = keep - yieldFree(policy.reserve, graphId);
      if (sup < room) return { ok: true };
      return { ok: false, why: room < keep
        ? `run_concurrency.supervisor_reserve ${sup}/${keep} · yield_last keeps ${keep - room} free for the other members (partition · live=${live}, pending=${pending})`
        : `run_concurrency.supervisor_reserve ${sup}/${keep} full (partition · live=${live}, pending=${pending})` };
    }
    if (landingSlots > 0) {
      if (ordinary < nonSupervisorMax && critical < landingSlots && attempt <= 1 && landing?.graphs.includes(graphId)) return { ok: true };
      if (ordinary < nonSupervisorMax && ordinary - Math.min(critical, landingSlots) < nonSupervisorMax - landingSlots) return { ok: true };
      return { ok: false, why: `run_concurrency.hq_max=${policy.hqMax} − supervisor reserve ${keep} − landing critical reserve ${landingSlots} reached (live=${live}, pending=${pending}, landing critical=${critical})` };
    }
    if (ordinary < nonSupervisorMax) return { ok: true };
    return { ok: false, why: `run_concurrency.hq_max=${policy.hqMax} − supervisor reserve ${keep} reached for ordinary runs (partition · live=${live}, pending=${pending})` };
  }
  if (policy.reserve && (policy.reserve.mode ?? 'carve') === 'carve') {
    // TRIGGER-RESERVE-CARVE: total ≤ hq_max · ordinary ≤ hq_max − slots (the reserve stays free for its graphs) · a reserved graph
    // takes any free slot (its own or an ordinary one nobody uses).
    const keep = Math.min(slots, policy.hqMax - 1);
    const total = holders.length;
    if (wantsReserve) {
      // A retry of a reserved graph counts as ordinary, so a free reserve slot stays open even when the ordinary share is full.
      // RESERVE-MEMBER-PRIORITY r1: a last-ranked member borrows a free slot only while the reserve's keep_free empty slots stay
      // empty — `total < hq_max` alone let it take the reserve's last free slot when the ordinary share was full.
      const free = yieldFree(policy.reserve, graphId);
      const left = free ? Math.max(0, Math.min(free, keep - sup)) : 0;
      if (sup < keep - free || total + left < policy.hqMax) return { ok: true };
      return { ok: false, why: free
        ? `run_concurrency.supervisor_reserve ${sup}/${keep} · yield_last keeps ${free} free for the other members (carve · total=${total}/${policy.hqMax} · live=${live}, pending=${pending})`
        : `run_concurrency.hq_max=${policy.hqMax} reached · supervisor reserve ${sup}/${keep} carved inside (live=${live}, pending=${pending})` };
    }
    if (total < policy.hqMax && ordinary < policy.hqMax - keep) return { ok: true };
    return { ok: false, why: `run_concurrency.hq_max=${policy.hqMax} − supervisor reserve ${keep} reached for ordinary runs (live=${live}, pending=${pending})` };
  }
  const sharedUsed = ordinary + Math.max(0, sup - slots);
  if (wantsReserve) {
    if (sup < slots || sharedUsed < policy.hqMax) return { ok: true };
    return { ok: false, why: `run_concurrency.hq_max=${policy.hqMax} reached and supervisor reserve ${sup}/${slots} full (live=${live}, pending=${pending})` };
  }
  if (sharedUsed < policy.hqMax) return { ok: true };
  return { ok: false, why: `run_concurrency.hq_max=${policy.hqMax} reached (live=${live}, pending=${pending})` };
}

function parseReflexLane(raw: unknown): ReflexLane | undefined {
  if (raw === undefined) return undefined;
  const fail = (key: string, what: string): never => { throw new Error(`trigger-registry policy: run_concurrency.reflex_lane${key ? `.${key}` : ''} must be ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('', 'a map');
  const r = raw as Record<string, unknown>;
  const int = (key: string): number => {
    const v = r[key];
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(key, 'a positive integer');
  };
  const exempt = r.start_rate_exempt;
  if (exempt !== undefined && typeof exempt !== 'boolean') fail('start_rate_exempt', 'a boolean');
  const own = r.per_graph;
  if (own !== undefined && (!own || typeof own !== 'object' || Array.isArray(own)
    || Object.values(own).some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0))) fail('per_graph', 'a map of positive integers');
  return { max: int('max'), runTimeoutSec: int('run_timeout_sec'), ...(own ? { perGraph: own as Record<string, number> } : {}), ...(exempt ? { startRateExempt: true } : {}) };
}

// The missing-knob fallback is part of the landing admission contract.
const DEFAULT_LANDING_CRITICAL_SLOTS = 1;

function parseLandingCritical(raw: unknown): SupervisorReserve['landingCritical'] {
  if (raw === undefined) return undefined;
  const block = raw as { graphs?: unknown; slots_range?: unknown } | null;
  const graphs = block?.graphs;
  const range = block?.slots_range;
  const prefix = 'trigger-registry policy: run_concurrency.supervisor_reserve.landing_critical';
  if (!Array.isArray(graphs) || !graphs.length || !graphs.every(g => typeof g === 'string' && g.length > 0)) {
    throw new Error(`${prefix}.graphs must be a non-empty list of graph ids`);
  }
  if (!Array.isArray(range) || range.length !== 2 || !range.every(n => Number.isSafeInteger(n) && n >= 0) || range[0] > range[1]) {
    throw new Error(`${prefix}.slots_range must be an ordered pair of non-negative integers`);
  }
  const [lo, hi] = range as [number, number];
  return { graphs, slotsRange: [lo, hi], slots: Math.min(hi, Math.max(lo, DEFAULT_LANDING_CRITICAL_SLOTS)) };
}

function knobRange(raw: unknown, key: string, defaults: number[]): [number, number] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length !== 2 || !raw.every(Number.isSafeInteger) || raw[0] <= 0 ||
      raw[0] > raw[1] || defaults.some(n => n < raw[0] || n > raw[1])) {
    throw new Error(`trigger-registry policy: ${key} must be a positive integer range containing the defaults`);
  }
  return [raw[0], raw[1]];
}

/** One GUARDIAN snapshot per tick. Resolve against the unmodified pack so a failed read cannot retain a prior override. */
function tickKnobs(policy: RunTimeoutPolicy, stateRoot: string): RunTimeoutPolicy {
  const notices: TriggerKnobNotice[] = [];
  const r = policy.reserve;
  const values = new Map<string, number>();
  try {
    const { knobPath, loadElanLedgerPolicy } = require('../kit/elan-ledger/policy.js') as typeof import('../kit/elan-ledger/policy.js');
    const file = knobPath(stateRoot, 'GUARDIAN', loadElanLedgerPolicy());
    if (existsSync(file)) {
      const { readKnobs } = require('../kit/elan-ledger/knob.js') as typeof import('../kit/elan-ledger/knob.js');
      const ledger = readKnobs(file);
      // Preserve original change order when verification of an older change arrives late.
      const changes = new Map(ledger.filter(row => row.elan === 'GUARDIAN').map(row => [row.id, row]));
      for (const row of changes.values()) {
        values.set(row.knob, row.status === 'applied' || row.status === 'kept' ? row.to : row.from);
      }
    }
  } catch (error) {
    notices.push({ event: 'trigger-knob-read-failed', level: 'warn', error: String(error) });
  }
  function resolveKnob(knob: string, fallback: number, range?: readonly [number, number]): number {
    const requested = values.get(knob);
    if (!range || requested === undefined || !Number.isFinite(requested)) return fallback;
    const effective = Math.min(range[1], Math.max(range[0], Math.trunc(requested)));
    if (requested !== effective) notices.push({ event: 'trigger-knob-clamped', knob, requested, effective });
    return effective;
  }
  const perGraph = { ...policy.perGraph };
  for (const id of Object.keys(perGraph)) {
    perGraph[id] = resolveKnob(`trigger.per_graph.${id}`, perGraph[id]!, policy.perGraphRange);
  }
  const landing = r?.landingCritical;
  const reserve = r && { ...r, slots: resolveKnob('trigger.supervisor_reserve.slots', r.slots, r.slotsRange),
    ...(landing ? { landingCritical: { ...landing, slots: resolveKnob('trigger.landing_critical_slots', landing.slots, landing.slotsRange) } } : {}) };
  const g = policy.startRate?.groups;
  let startRate = policy.startRate;
  if (g) {
    const perGroup: Record<string, number> = { ...g.perGroup };
    for (const [knob] of values) {
      const m = /^trigger\.group_budget\.(.+)$/.exec(knob);
      if (m && m[1] !== 'default') { const id = m[1]!.trim().toUpperCase(); perGroup[id] = resolveKnob(knob, perGroup[id] ?? g.defaultBudget, g.range); }
    }
    startRate = { ...policy.startRate!, groups: { ...g, defaultBudget: resolveKnob('trigger.group_budget.default', g.defaultBudget, g.range), perGroup } };
  }
  for (const notice of notices) debug.log('loops.trigger-registry', notice.event, notice, { level: 'warn' });
  return { ...policy, perGraph, ...(reserve ? { reserve } : {}), ...(startRate ? { startRate } : {}), ...(notices.length ? { knobNotices: notices } : {}) };
}

function parseReserve(raw: unknown): SupervisorReserve | undefined {
  if (raw === undefined) return undefined;
  const fail = (key: string, what: string): never => { throw new Error(`trigger-registry policy: run_concurrency.supervisor_reserve.${key} must be ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('', 'a map');
  const r = raw as Record<string, unknown>;
  const int = (key: string): number => {
    const v = r[key];
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(key, 'a positive integer');
  };
  const graphs = r.graphs ?? [];
  const derive = r.derive_authority ?? [];
  if (!Array.isArray(derive) || !derive.every(a => typeof a === 'string' && a.length > 0)) fail('derive_authority', 'a list of agent.yaml authority values');
  // SUPERVISOR-RESERVE-RESHAPE: with a derive rule the hand list holds the exceptions only (it may be empty).
  if (!Array.isArray(graphs) || (!graphs.length && !(derive as string[]).length) || !graphs.every(g => typeof g === 'string' && g.length > 0)) fail('graphs', 'a list of graph ids (non-empty without derive_authority)');
  const cardTo = r.card_to;
  if (typeof cardTo !== 'string' || !cardTo) fail('card_to', 'an owner address');
  const mode = r.mode ?? 'carve';
  if (mode !== 'carve' && mode !== 'additive' && mode !== 'partition') fail('mode', 'carve | additive | partition');
  const kpiInputs = r.derive_kpi_inputs;
  if (kpiInputs !== undefined && kpiInputs !== 'primary') fail('derive_kpi_inputs', 'primary');
  if (kpiInputs && !(derive as string[]).length) fail('derive_kpi_inputs', 'used with derive_authority');
  const batch = r.batch_over_sec === undefined ? undefined : int('batch_over_sec');
  const landingCritical = parseLandingCritical(r.landing_critical);
  if (landingCritical && mode !== 'partition') fail('landing_critical', 'used with partition mode');
  const yieldLast = parseYieldLast(r.yield_last, int('slots'));
  const slotsRange = knobRange(r.slots_range, 'supervisor_reserve.slots_range', [int('slots')]);
  if (slotsRange && slotsRange[0] <= (yieldLast?.keepFree ?? 0)) fail('slots_range', 'above yield_last.keep_free');
  return { ...(slotsRange ? { slotsRange } : {}), slots: int('slots'), graphs: graphs as string[], lagMin: int('lag_min'), shedMax: int('shed_max'), cardTo: cardTo as string, mode: mode as 'carve' | 'additive' | 'partition',
    ...((derive as string[]).length ? { deriveAuthority: derive as string[] } : {}), ...(kpiInputs ? { deriveKpiInputs: 'primary' as const } : {}),
    ...(batch !== undefined ? { batchOverSec: batch } : {}), ...(landingCritical ? { landingCritical } : {}), ...(yieldLast ? { yieldLast } : {}) };
}

function parseYieldLast(raw: unknown, slots: number): SupervisorReserve['yieldLast'] {
  if (raw === undefined) return undefined;
  const fail = (key: string, what: string): never => { throw new Error(`trigger-registry policy: run_concurrency.supervisor_reserve.yield_last${key ? `.${key}` : ''} must be ${what}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('', 'a map');
  const r = raw as Record<string, unknown>;
  const graphs = r.graphs;
  if (!Array.isArray(graphs) || !graphs.length || !graphs.every(g => typeof g === 'string' && g.length > 0)) fail('graphs', 'a non-empty list of graph ids');
  const keepFree = r.keep_free;
  if (typeof keepFree !== 'number' || !Number.isSafeInteger(keepFree) || keepFree < 1 || keepFree >= slots) fail('keep_free', `an integer in 1..${slots - 1} (below slots)`);
  return { graphs: graphs as string[], keepFree: keepFree as number };
}

/** Pure: the trigger-registry pack text → its launch policy. Throws on a missing / non-positive value. */
export function parseRunTimeoutPolicy(text: string): RunTimeoutPolicy {
  const y = (parseYaml(text) ?? {}) as { version?: unknown; run_timeout?: Record<string, unknown>; run_concurrency?: { hq_max?: unknown; supervisor_reserve?: unknown; reflex_lane?: unknown; start_rate?: unknown } };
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
  const reserve = parseReserve(y.run_concurrency?.supervisor_reserve);
  const reflex = parseReflexLane(y.run_concurrency?.reflex_lane);
  const parsedRate = parseStartRate(y.run_concurrency?.start_rate);
  const startRate = parsedRate && reserve?.mode === 'partition' ? { ...parsedRate, partition: true } : parsedRate;
  const perGraphRange = knobRange(block.per_graph_range, 'run_timeout.per_graph_range', Object.values(per));
  return { hqMax, defaultSec, ...(perGraphRange ? { perGraphRange } : {}), perGraph: per, lagWarnSec: pos(block.lag_warn_sec, 'lag_warn_sec'),
    deferSec: pos(block.defer_sec, 'defer_sec'), ...(reserve ? { reserve } : {}), ...(reflex ? { reflex } : {}), ...(startRate ? { startRate } : {}) };
}

const SHIPPED_POLICY = resolve(import.meta.dir, '../..', 'graphs', 'policies', 'trigger-registry.yaml');
export function loadRunTimeoutPolicy(path = SHIPPED_POLICY, stateRoot?: string): RunTimeoutPolicy {
  const text = readFileSync(path, 'utf8');
  const policy = parseRunTimeoutPolicy(path === SHIPPED_POLICY ? withOpsValuesText('trigger-registry.yaml', text, { stateRoot }) : text);
  const r = policy.reserve;
  if (!r?.deriveAuthority?.length) return policy;
  // the pack's sibling graphs/loop-agents (a pinned install reads its own tree)
  return { ...policy, reserve: deriveReserveMembers(r, join(dirname(dirname(path)), 'loop-agents')) };
}

/**
 * SUPERVISOR-RESERVE-RESHAPE (OP 12-11 · 대표 16:5x «감독 예약 몫 구성 — 알아서 정리»): the ONE membership rule. Three days of hand
 * additions (10 · 12-09 08:2x → 12-11 12:5x, each «another supervisor input starved») end here:
 *   candidate = a derive_authority agent's own tick ∪ a graph its `supervises:` names for one of its `tier: primary` KPIs
 *               (derive_kpi_inputs: primary) ∪ the pack's `graphs` (exceptions — bodies no supervises edge names yet)
 *   inputs    = the graphs it supervises for its other own KPIs — ordinary share, first in line after the reserve
 *   member    = a candidate that is not reflex lane and not a batch — decided per tick from the REGISTERED declarations
 *               (classifyReserve), so the lane and the run cap are read where the registry reads them.
 * A supervises row naming no KPI of the agent is a detector it owns, not an input it reads. Unreadable agent dirs are skipped.
 */
export function deriveReserveMembers(r: SupervisorReserve, loopAgentsDir: string): SupervisorReserve {
  const out = new Set<string>(r.graphs); const inputs = new Set<string>();
  const want = new Set(r.deriveAuthority ?? []);
  let ids: string[] = [];
  try { ids = readdirSync(loopAgentsDir).sort(); } catch { ids = []; }
  for (const id of ids) {
    try {
      const y = parseYaml(readFileSync(join(loopAgentsDir, id, 'agent.yaml'), 'utf8')) as {
        authority?: unknown; wake?: { registered_as?: unknown }; kpis?: { name?: unknown }[]; supervises?: { graph?: unknown; kpis?: unknown }[] } | null;
      const tick = y?.wake?.registered_as;
      if (typeof y?.authority !== 'string' || !want.has(y.authority) || typeof tick !== 'string' || !tick) continue;
      out.add(tick);
      if (!r.deriveKpiInputs) continue;
      const kpis = (Array.isArray(y.kpis) ? y.kpis : []) as { name?: unknown; tier?: unknown }[];
      const own = new Set(kpis.map(k => k?.name).filter((n): n is string => typeof n === 'string'));
      const primary = new Set(kpis.filter(k => k?.tier === 'primary').map(k => k?.name).filter((n): n is string => typeof n === 'string'));
      for (const s of Array.isArray(y.supervises) ? y.supervises : []) {
        if (typeof s?.graph !== 'string' || !Array.isArray(s.kpis)) continue;
        const names = s.kpis.filter((k): k is string => typeof k === 'string');
        if (names.some(k => primary.has(k))) out.add(s.graph);
        else if (names.some(k => own.has(k))) inputs.add(s.graph);
      }
    } catch { /* not an agent dir */ }
  }
  for (const g of out) inputs.delete(g);
  return { ...r, graphs: [...out].sort(), ...(inputs.size ? { inputs: [...inputs].sort() } : {}) };
}

/** One registered trigger's class inputs (graph_trigger_registry decl: `lane` · `goalDeadlineMin`). */
export interface ReserveDecl { graphId: string; lane?: 'reflex'; goalDeadlineMin?: number }

/**
 * SUPERVISOR-RESERVE-RESHAPE — the candidates minus the reflex lane (its own lane already) and minus a batch (run cap — per_graph
 * or the declared goal deadline — above batch_over_sec: it runs in the ordinary share under that cap, never holds the reserve, never
 * sheds for it · res-burst-lease 120 min held the reserve 20–60 min and shed fleet-conductor 23× on 12-11). A candidate with no
 * registered declaration stays (an id not registered yet simply never matches). `excluded` names why, for the roll-up.
 */
export function classifyReserve(policy: RunTimeoutPolicy, decls: readonly ReserveDecl[], stateRoot?: string): RunTimeoutPolicy {
  if (stateRoot !== undefined && (policy.perGraphRange || policy.reserve?.slotsRange || policy.reserve?.landingCritical || policy.startRate?.groups)) {
    policy = tickKnobs(policy, stateRoot);
  }
  const r = policy.reserve;
  if (!r) return policy;
  const byId = new Map(decls.map(d => [d.graphId, d]));
  const graphs: string[] = []; const excluded: Record<string, string> = {}; const inputs = new Set(r.inputs ?? []);
  for (const id of r.graphs) {
    const d = byId.get(id);
    if (d?.lane === 'reflex') { excluded[id] = 'reflex lane'; continue; }
    const cap = runTimeoutSec(policy, id, d?.goalDeadlineMin);
    // a batch still feeds a supervisor: it waits first in line in the ordinary share (land-graph · lands_per_hour)
    if (d && r.batchOverSec !== undefined && cap > r.batchOverSec) { excluded[id] = `batch · run cap ${cap}s > ${r.batchOverSec}s`; inputs.add(id); continue; }
    graphs.push(id);
  }
  const landing = r.landingCritical;
  const landingCritical = landing && {
    ...landing,
    graphs: landing.graphs.filter(id => !graphs.includes(id) && byId.get(id)?.lane !== 'reflex'),
  };
  return { ...policy, reserve: { ...r, graphs, ...(inputs.size ? { inputs: [...inputs].sort() } : {}), ...(Object.keys(excluded).length ? { excluded } : {}),
    ...(landingCritical ? { landingCritical } : {}) } };
}

/** SUPERVISOR-RESERVE-DERIVED: the wake.registered_as trigger of every graphs/loop-agents/<id>/agent.yaml whose top-level
 *  `authority:` is one of `authorities` (sorted · an unreadable / trigger-less agent.yaml is skipped — fail-open to the hand list). */
export function loopAgentReserveGraphs(loopAgentsDir: string, authorities: readonly string[]): string[] {
  const want = new Set(authorities); const out = new Set<string>();
  let ids: string[] = [];
  try { ids = readdirSync(loopAgentsDir); } catch { return []; }
  for (const id of ids) {
    try {
      const y = parseYaml(readFileSync(join(loopAgentsDir, id, 'agent.yaml'), 'utf8')) as { authority?: unknown; wake?: { registered_as?: unknown } } | null;
      const trig = y?.wake?.registered_as;
      if (typeof y?.authority === 'string' && want.has(y.authority) && typeof trig === 'string' && trig) out.add(trig);
    } catch { /* not an agent dir */ }
  }
  return [...out].sort();
}

/**
 * The kill cap for one run (TRIGGER-RUN-CAP-DEADLINE): a per_graph entry is authoritative (it may be shorter on purpose — gate-desk);
 * otherwise the graph's own declared goal_deadline_min wins over the default when it is longer — a 70-min repair is never cut at 20 min.
 */
export const runTimeoutSec = (policy: RunTimeoutPolicy, graphId: string, goalDeadlineMin?: number, lane?: TriggerLane): number => {
  // TWO-TIER-CLOCK-REFLEX-THINK: a reflex run is bounded by its lane, not by its goal deadline.
  if (lane === 'reflex' && policy.reflex) return policy.reflex.perGraph?.[graphId] ?? policy.reflex.runTimeoutSec;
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
export async function spawnRunLaunch(pinned: string, stateRoot: string, runId: string, ownGroup?: string): Promise<LaunchedProcess> {
  return spawnTick(pinned, stateRoot, ['run-launch', runId], ownGroup);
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
export type TriggerBrain = (prompt: string) => Promise<string>;

/** The brain door `eln graph run` uses (cli/workflow → llm routing · no model pinned here) · null when it cannot load. */
export async function defaultTriggerBrain(): Promise<TriggerBrain | null> {
  try {
    const { buildCliWorkflowDeps } = await import('../cli/workflow.js');
    const deps = buildCliWorkflowDeps();
    return prompt => deps.callLLM({ prompt });
  } catch (error) {
    debug.log('loops.trigger-launch', 'brain-door-unavailable', { error: String(error) }, { level: 'warn' });
    return null;
  }
}

/** Node ids of a graph file that call an LLM themselves: prompt · classify · decision with `mode: llm`. Unreadable file → []. */
export function graphLlmNodes(graphPath: string): string[] {
  try {
    const { readGraphFile } = require('../graph-v2/graph-document.js') as typeof import('../graph-v2/graph-document.js');
    const doc = readGraphFile(graphPath) as { nodes?: Array<{ node_id?: string; kind?: string; decision?: { mode?: string } }> };
    return (doc?.nodes ?? []).filter(n => n && (n.kind === 'prompt' || n.kind === 'classify' || (n.kind === 'decision' && n.decision?.mode === 'llm')))
      .map(n => String(n.node_id ?? '?'));
  } catch { return []; }
}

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
  brain: () => Promise<TriggerBrain | null> = defaultTriggerBrain,
  graphRunner?: typeof import('../graph-runner/runner.js').runGraph,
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
    // GRAPH-TRIGGER-LLM-INJECT: a trigger-launched run gets the same brain door as `eln graph run` (deps.callLLM). A graph whose
    // own nodes need an LLM and no door resolves is refused before start — a failed launch the tick turns into an exception card.
    const llmNodes = run ? [] : graphLlmNodes(launch.graphPath);
    const door = llmNodes.length ? await brain() : undefined;
    if (llmNodes.length && !door) throw new Error(`refused before start: LLM nodes [${llmNodes.join(', ')}] but no brain door (deps.callLLM) resolved`);
    let lazy: Promise<TriggerBrain | null> | undefined;
    const callLLM: TriggerBrain = door ?? (async prompt => {
      const resolved = await (lazy ??= brain());
      if (!resolved) throw new Error('no brain door (deps.callLLM) resolved for a trigger run');
      return resolved(prompt);
    });
    result = await (run ?? (async (graphPath, inp, id, signal) => {
      const { runGraph } = await import('../graph-runner/runner.js');
      const state = await (graphRunner ?? runGraph)(graphPath, {
        input: inp as Record<string, unknown>,
        runId: id,
        quiet: true,
        ...(signal ? { signal } : {}),
        deps: { root: stateRoot, startedBy: 'trigger', callLLM },
      });
      try {
        const { triggerDeclDefaults } = await import('./trigger-registry.js');
        const memo = triggerDeclDefaults().memo;
        if (memo?.enabled && (state.status === 'done' || state.status === 'failed')) resultFp = resultFingerprint(state, memo.ignoreFields);
      } catch (error) { warnMemo(error); }
      return { status: state.status, ...(state.status === 'done' ? {} : { error: `${state.status}: ${state.reason ? `${state.reason}; ` : ''}ended at ${state.path.at(-1) ?? '?'}` }) };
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
  /** Start time of the most recent firing, for chronological roll-ups. */
  startedAt?: string;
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
    rows.push({ graphId: l.graphId, startedAt: l.startedAt, inFlightSec, timeoutSec, launchDelaySec: delay, lastStatus: l.status,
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
