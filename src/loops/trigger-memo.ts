import type { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import { DEAD_AFTER_CADENCES } from '../kit/heartbeat/index.js';
import { failureWhyIdentity } from '../graph-runner/failure-reason.js';

/** The node output field that carries a failure reason (scripts/graph-cmd-outcome.ts · kit/ops-work step). */
const WHY_FIELD = 'why';

export interface MemoPolicy {
  enabled: boolean;
  k: number;
  skipConditionFires: boolean;
  maxSkipMs: number;
  freshnessMs: number;
  ignoreFields: Set<string>;
  exempt: Bun.Glob[];
}

export function parseMemoPolicy(raw: unknown, root: string): MemoPolicy | null {
  if (raw === undefined) return null; // Pack predates memo.
  const m = raw as Record<string, unknown> | null;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string' && s.trim().length > 0);
  if (!m || typeof m.enabled !== 'boolean' || typeof m.k !== 'number' || !Number.isSafeInteger(m.k) || m.k < 2
    || typeof m.max_skip_min !== 'number' || !Number.isFinite(m.max_skip_min) || m.max_skip_min <= 0
    || (m.skip_condition_fires !== undefined && typeof m.skip_condition_fires !== 'boolean')
    || !strings(m.ignore_fields) || !strings(m.exempt)) throw new Error('trigger-registry policy: invalid memo block');
  const policy = { enabled: m.enabled, k: m.k, maxSkipMs: m.max_skip_min * 60_000,
    skipConditionFires: m.skip_condition_fires === true, freshnessMs: 0, ignoreFields: new Set(m.ignore_fields), exempt: m.exempt.map(s => new Bun.Glob(s)) };
  if (!policy.enabled) return policy;
  try { policy.freshnessMs = memoFreshnessMin(root) * 60_000; }
  catch (error) { warnMemo(error); return null; }
  return policy;
}

function memoFreshnessMin(root: string): number {
  // graphs/policies/silence-watch-sources.yaml and graphs/triggers/watchers-check-agent.yaml own these thresholds.
  const silence = parse(readFileSync(resolve(root, 'graphs/policies/silence-watch-sources.yaml'), 'utf8')).sources;
  const rawWatchers = parse(readFileSync(resolve(root, 'graphs/triggers/watchers-check-agent.yaml'), 'utf8')) as { body?: Record<string, unknown> } | null;
  const watchers = rawWatchers?.body ?? {};
  const heartbeatMin: unknown = watchers.heartbeat_every_min;
  const silenceThresholds: unknown[] = [silence.mail.sla_min, silence.mail.sla_min_op, silence.seats.stalled_supervisor_sla_min,
    silence.release_phase.silence_min, silence.main_red.silence_min];
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (!silenceThresholds.every(valid) || !valid(heartbeatMin))
    throw new Error('trigger-registry policy: invalid watcher freshness threshold');
  return Math.min(...silenceThresholds, heartbeatMin * DEAD_AFTER_CADENCES);
}

const VOLATILE = /\b(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi;

export function resultFingerprint(state: Pick<GraphRunState, 'path' | 'nodes'>, ignored: ReadonlySet<string>): string {
  const normalize = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(VOLATILE, '<volatile>');
    if (Array.isArray(value)) return value.map(normalize);
    // LAND-TICK-FAIL-REASON-VISIBLE (review core#10.0): a failure `why` counts by its repeat identity (pid · duration · ids folded) —
    // a varying pid must not break the same-failure streak; the raw why stays in the run and on the card.
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !ignored.has(key)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, v]) => [key, key === WHY_FIELD && typeof v === 'string' ? failureWhyIdentity(v) : normalize(v)]));
    return value;
  };
  const outputs = state.nodes.filter(node => node.executed).map(({ output }) => {
    let value = output;
    if (typeof output === 'string') {
      try { value = JSON.parse(output); } catch { /* plain node output */ }
    }
    return normalize(value);
  });
  return new Bun.CryptoHasher('sha256').update(JSON.stringify([state.path, outputs])).digest('hex');
}

let warned = false;
export function warnMemo(error: unknown): void {
  if (warned) return;
  warned = true;
  debug.log('loops.trigger-registry', 'memo-unavailable', { error: String(error).slice(0, 200) }, { level: 'warn' });
}

/** sha256 of the graph file's bytes · null = unreadable. A memo skip holds only while the content is the one last launched. */
export function graphDigest(path: string): string | null {
  try { return new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex'); }
  catch { return null; }
}

/** Consecutive completed exception windows, ordered by their scheduled window; in-flight windows do not erase history. */
export function readTriggerExceptionStreak(db: Database, graphId: string): { count: number; firstAt: string | null } {
  const row = db.query<{ count: number; first_at: string | null }, [string, string]>(
    `SELECT COUNT(*) AS count, MIN(updated_at) AS first_at FROM graph_trigger_fires
     WHERE graph_id = ? AND status = 'exception'
       AND window > COALESCE((SELECT MAX(window) FROM graph_trigger_fires WHERE graph_id = ? AND status = 'done'), '')`,
  ).get(graphId, graphId);
  return { count: row?.count ?? 0, firstAt: row?.first_at ?? null };
}

export const readTriggerLatestWindow = (db: Database, graphId: string): string =>
  db.query<{ w: string | null }, [string]>('SELECT MAX(window) AS w FROM graph_trigger_fires WHERE graph_id = ?').get(graphId)?.w ?? '';

/** ONE-LETTER-PER-CAUSE: every letter a trigger's failures sent, kept apart from the fire that sent it: a retry of that fire clears its card,
 *  and the letter must still be found when the run works. `due_at` = the run works again; `answered_at` = the letter is closed. */
export function keepLetter(db: Database, graphId: string, card: string, recipient: string, window: string, cause: string | null): void {
  if (card.startsWith('card-post-failed')) return;
  db.query('INSERT OR IGNORE INTO graph_trigger_letters (graph_id, card, recipient, window, cause) VALUES (?, ?, ?, ?, ?)')
    .run(graphId, card, recipient, window, cause === null ? null : failureWhyIdentity(cause));
}

/** The letter already sent for this cause since the last run that worked (null = none). On 12-23 one timeout sent the owner an exception
 *  letter per window, an outcome alarm and two health letters. A pid, a duration or a run id in the cause is not a new cause. */
export function letterForCause(db: Database, graphId: string, cause: string, window?: string): string | null {
  const card = db.query<{ card: string }, [string, string]>('SELECT card FROM graph_trigger_letters WHERE graph_id = ? AND cause = ? AND due_at IS NULL ORDER BY rowid LIMIT 1')
    .get(graphId, failureWhyIdentity(cause))?.card ?? null;
  // It stands for this window too: a run that works in an earlier window does not answer it.
  if (card && window) db.query('UPDATE graph_trigger_letters SET window = ? WHERE graph_id = ? AND card = ? AND window < ?').run(window, graphId, card, window);
  return card;
}

/** Close the letters that a working run (or a newer letter) answered. One that could not be closed stays due, and the next tick tries again. */
function answerLetters(db: Database, graphId: string, now: Date, answered?: (letters: string[]) => readonly string[]): void {
  db.query(`UPDATE graph_trigger_letters SET due_at = ? WHERE graph_id = ? AND due_at IS NULL
    AND EXISTS (SELECT 1 FROM graph_trigger_fires f WHERE f.graph_id = graph_trigger_letters.graph_id AND f.status = 'done' AND f.window >= graph_trigger_letters.window)`).run(now.toISOString(), graphId);
  if (!answered) return;
  const due = db.query<{ card: string }, [string]>('SELECT card FROM graph_trigger_letters WHERE graph_id = ? AND due_at IS NOT NULL AND answered_at IS NULL').all(graphId).map(row => row.card);
  if (!due.length) return;
  let closed: readonly string[];
  try { closed = answered(due); } catch (error) { debug.log('loops.trigger-registry', 'letters-stay-due', { graphId, due, error: String(error).slice(0, 200) }, { level: 'warn' }); return; }
  // Only the letters the store says it closed: one it did not find or could not write stays due.
  for (const card of closed) db.query('UPDATE graph_trigger_letters SET answered_at = ? WHERE graph_id = ? AND card = ?').run(now.toISOString(), graphId, card);
}

/** TRIGGER-WINDOW-LATENESS (./trigger-lateness.ts) */
export interface StretchPolicy { readonly ratio: number; readonly hours: number; readonly minWindows: number; readonly lastRuns: number; readonly openAt: number; readonly clearBelow: number }
export interface LatePolicy { readonly stretch?: StretchPolicy; readonly cadenceFloorMinutes: number; readonly openAt: number; readonly clearBelow: number }
export interface TriggerHealthPolicy {
  consecutiveExceptions: number;
  unresolvedMinutes: number;
  responseDeadlineMinutes: number;
  deliveryLeaseMinutes: number;
  completionMaxExceptions: number;
  completionMedianMinutes: number;
  responsible: string;
  inform: string;
  owners: Record<string, string>;
  /** How many overdue episodes one hour may hand to repair · absent (an older override file) = none is handed over */
  repairsPerHour?: number;
  /** Loops whose repair cell opens with the first notice, not after the response deadline */
  repairAtOnce?: readonly string[];
  /** absent (an older override file) = lateness is not judged */
  late?: LatePolicy;
}

export function loadTriggerHealthPolicy(): TriggerHealthPolicy {
  const shipped = new URL('./trigger-health-owner.policy.yaml', import.meta.url).pathname;
  const config = getElanousConfigDirOverride();
  const override = config ? join(config, basename(shipped)) : null;
  const raw = parse(readFileSync(override && existsSync(override) ? override : shipped, 'utf8')) as Record<string, unknown>;
  const positive = (key: string): number => {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`trigger health policy: invalid ${key}`);
    return value;
  };
  if (raw.version !== 1 || !raw.owners || typeof raw.owners !== 'object' || Array.isArray(raw.owners)
      || Object.values(raw.owners).some(v => typeof v !== 'string' || !v.trim())) throw new Error('trigger health policy: invalid owners');
  if (typeof raw.responsible !== 'string' || !raw.responsible.trim() || typeof raw.inform !== 'string' || !raw.inform.trim())
    throw new Error('trigger health policy: invalid recipients');
  return { consecutiveExceptions: positive('consecutive_exceptions'), unresolvedMinutes: positive('unresolved_minutes'),
    responseDeadlineMinutes: positive('response_deadline_minutes'), deliveryLeaseMinutes: positive('delivery_lease_minutes'),
    completionMaxExceptions: positive('completion_max_exceptions'), completionMedianMinutes: positive('completion_median_minutes'),
    responsible: raw.responsible, inform: raw.inform, owners: raw.owners as Record<string, string>,
    ...(Array.isArray(raw.repair_at_once) ? { repairAtOnce: raw.repair_at_once.map(String) } : {}),
    ...(raw.repairs_per_hour === undefined ? {} : { repairsPerHour: positive('repairs_per_hour') }),
    ...(raw.late_open_at === undefined ? {} : { late: { cadenceFloorMinutes: positive('late_cadence_floor_minutes'), openAt: positive('late_open_at'), clearBelow: positive('late_clear_below'),
      ...(raw.stretch_ratio === undefined ? {} : { stretch: { ratio: positive('stretch_ratio'), hours: positive('stretch_hours'), minWindows: positive('stretch_min_windows'), lastRuns: positive('stretch_last_runs'),
        openAt: positive('stretch_open_at'), clearBelow: positive('stretch_clear_below') } }) } }) };
}

export function ensureTriggerHealth(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_health (
    id INTEGER PRIMARY KEY, graph_id TEXT NOT NULL, owner TEXT NOT NULL, first_at TEXT NOT NULL,
    closed_at TEXT, cause TEXT NOT NULL, action TEXT NOT NULL, deadline_at TEXT NOT NULL,
    notified_at TEXT, escalated_at TEXT, first_window TEXT
  )`);
  const columns = db.query<{ name: string }, []>('PRAGMA table_info(graph_trigger_health)').all();
  if (!columns.some(column => column.name === 'first_window')) db.exec('ALTER TABLE graph_trigger_health ADD COLUMN first_window TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS graph_trigger_health_open ON graph_trigger_health(graph_id) WHERE closed_at IS NULL');
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_health_delivery (
    health_id INTEGER NOT NULL, role TEXT NOT NULL, recipient TEXT NOT NULL, claimed_at TEXT, sent_at TEXT,
    PRIMARY KEY (health_id, role)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_letters (
    graph_id TEXT NOT NULL, card TEXT NOT NULL, recipient TEXT NOT NULL, window TEXT NOT NULL, cause TEXT, due_at TEXT, answered_at TEXT, PRIMARY KEY (graph_id, card)
  )`);
}

/** Project the current fire history into one durable episode per trigger. */
export function syncTriggerHealth(db: Database, graphId: string, declaredOwner: string, now: Date, policy: TriggerHealthPolicy, answered?: (letters: string[]) => readonly string[]): void {
  const streak = readTriggerExceptionStreak(db, graphId);
  const open = db.query<{ id: number; first_at: string; first_window: string | null }, [string]>(
    'SELECT id, first_at, first_window FROM graph_trigger_health WHERE graph_id = ? AND closed_at IS NULL').get(graphId);
  if (open) {
    const recovery = open.first_window
      ? db.query<{ updated_at: string }, [string, string]>(
        // `>=`: a retry of the first failed window itself (retryWindow → done in that same window) is a recovery too.
        "SELECT updated_at FROM graph_trigger_fires WHERE graph_id = ? AND status = 'done' AND window >= ? ORDER BY window ASC LIMIT 1").get(graphId, open.first_window)
      : (!streak.count || streak.firstAt !== open.first_at) ? db.query<{ updated_at: string }, [string, string]>(
        "SELECT updated_at FROM graph_trigger_fires WHERE graph_id = ? AND status = 'done' AND julianday(updated_at) >= julianday(?) ORDER BY window ASC LIMIT 1").get(graphId, open.first_at) : null;
    if (recovery) {
      db.query('UPDATE graph_trigger_health SET closed_at = ? WHERE id = ? AND closed_at IS NULL').run(recovery.updated_at, open.id);
    }
  }
  answerLetters(db, graphId, now, answered);
  if (!streak.count || !streak.firstAt) return;
  const firstWindow = db.query<{ first_window: string }, [string, string]>(
    "SELECT MIN(window) AS first_window FROM graph_trigger_fires WHERE graph_id = ? AND status = 'exception' AND window > COALESCE((SELECT MAX(window) FROM graph_trigger_fires WHERE graph_id = ? AND status = 'done'), '')").get(graphId, graphId)?.first_window;
  const latest = db.query<{ error: string | null }, [string]>(
    "SELECT error FROM graph_trigger_fires WHERE graph_id = ? AND status = 'exception' ORDER BY window DESC LIMIT 1").get(graphId);
  const owner = policy.owners[graphId] ?? declaredOwner;
  const deadline = new Date(now.getTime() + policy.responseDeadlineMinutes * 60_000).toISOString();
  db.query(`INSERT INTO graph_trigger_health (graph_id, owner, first_at, cause, action, deadline_at, first_window)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(graphId, owner, streak.firstAt, latest?.error ?? 'unknown', 'investigate and repair', deadline, firstWindow ?? null);
  db.query('UPDATE graph_trigger_health SET owner = ?, cause = ? WHERE graph_id = ? AND closed_at IS NULL')
    .run(owner, latest?.error ?? 'unknown', graphId);
}

/** The R&R domain (graphs/policies/liaison-map.yaml rnr) whose C names who is consulted on a trigger health episode. */
export const TRIGGER_HEALTH_DOMAIN = '트리거 건강';
/** The R&R group that stands for «this trigger's owner» — resolved per episode to graph_trigger_health.owner. */
export const TRIGGER_OWNER_PARTY = 'TRIGGER-OWNER';

/** C of 트리거 건강 for one episode: TRIGGER-OWNER → the episode owner, other parties as written · no map → the owner alone. */
export function resolveTriggerHealthConsulted(consulted: readonly string[] | null | undefined, owner: string): string[] {
  const parties = consulted?.length ? consulted : [TRIGGER_OWNER_PARTY];
  return [...new Set(parties.map(party => party === TRIGGER_OWNER_PARTY ? owner : party))];
}

const REPAIR_ROLE = 'repair';
/** Episodes handed to repair in the last hour. */
export const repairsLastHour = (db: Database, now: Date): number => db.query<{ n: number }, [string, string]>(
  'SELECT COUNT(*) AS n FROM graph_trigger_health_delivery WHERE role = ? AND sent_at > ?').get(REPAIR_ROLE, new Date(now.getTime() - 3_600_000).toISOString())?.n ?? 0;
export async function notifyTriggerHealth(
  db: Database, graphId: string, now: Date, policy: TriggerHealthPolicy,
  post: (recipient: string, body: string) => Promise<string>,
  consulted: readonly string[] | null = null,
  repair?: (episode: { readonly graphId: string; readonly owner: string; readonly firstAt: string; readonly cause: string }) => boolean,
): Promise<void> {
  type Health = { id: number; owner: string; first_at: string; cause: string; action: string; deadline_at: string; notified_at: string | null; first_window: string | null };
  const getOpen = () => db.query<Health, [string]>('SELECT * FROM graph_trigger_health WHERE graph_id = ? AND closed_at IS NULL').get(graphId);
  const at = now.toISOString();
  const open = getOpen();
  if (!open) return;
  const streak = readTriggerExceptionStreak(db, graphId);
  if (!open.notified_at && (streak.count >= policy.consecutiveExceptions
      || now.getTime() - Date.parse(open.first_at) >= policy.unresolvedMinutes * 60_000)) {
    db.transaction(() => {
      const deadline = new Date(now.getTime() + policy.responseDeadlineMinutes * 60_000).toISOString();
      const changed = db.query('UPDATE graph_trigger_health SET notified_at = ?, deadline_at = ? WHERE id = ? AND notified_at IS NULL AND closed_at IS NULL')
        .run(at, deadline, open.id).changes;
      if (!changed) return;
      // One letter for each address, whatever number of roles it has.
      const insert = db.query('INSERT OR IGNORE INTO graph_trigger_health_delivery (health_id, role, recipient) VALUES (?, ?, ?)');
      const told = new Set<string>();
      const enqueue = { run: (id: number, role: string, to: string) => { if (!told.has(to)) { told.add(to); insert.run(id, role, to); } } };
      for (const party of resolveTriggerHealthConsulted(consulted, open.owner)) {
        enqueue.run(open.id, party === open.owner ? 'owner' : `consult:${party}`, party);
      }
      enqueue.run(open.id, 'responsible', policy.responsible);
      enqueue.run(open.id, 'inform', policy.inform);
    }).immediate();
  }
  // By the count of exceptions alone: a notice that went out earlier (one exception, six hours open) neither opens the repair nor holds it back.
  if (repair && streak.count >= policy.consecutiveExceptions && policy.repairAtOnce?.includes(graphId))
    db.query('INSERT OR IGNORE INTO graph_trigger_health_delivery (health_id, role, recipient) VALUES (?, ?, ?)').run(open.id, REPAIR_ROLE, 'RECOVERY');
  const active = getOpen();
  if (!active?.notified_at) return;
  if (now.getTime() > Date.parse(active.deadline_at)) {
    // Escalation state: the first overdue tick stamps escalated_at and queues the one overdue notice (KPI «escalated»).
    db.transaction(() => {
      db.query('UPDATE graph_trigger_health SET escalated_at = ? WHERE id = ? AND escalated_at IS NULL AND closed_at IS NULL').run(at, active.id);
      db.query('INSERT OR IGNORE INTO graph_trigger_health_delivery (health_id, role, recipient) VALUES (?, ?, ?)')
        .run(active.id, 'overdue', policy.inform);
      // TRIGGER-HEALTH-TO-REPAIR: mail alone repaired nothing (12-22: 28 open episodes, the oldest 12 days; heal-agent's was mailed and
      // passed on by mail). An overdue episode goes once to the failure inbox, whose RECOVERY owner turns it into a repair cell.
      if (repair) db.query('INSERT OR IGNORE INTO graph_trigger_health_delivery (health_id, role, recipient) VALUES (?, ?, ?)')
        .run(active.id, REPAIR_ROLE, 'RECOVERY');
    }).immediate();
  }
  const deliveries = db.query<{ role: string; recipient: string }, [number]>(
    'SELECT role, recipient FROM graph_trigger_health_delivery WHERE health_id = ? AND sent_at IS NULL ORDER BY rowid').all(active.id);
  const expired = new Date(now.getTime() - policy.deliveryLeaseMinutes * 60_000).toISOString();
  for (const delivery of deliveries) {
    const claimed = db.query(`UPDATE graph_trigger_health_delivery SET claimed_at = ?
      WHERE health_id = ? AND role = ? AND sent_at IS NULL AND (claimed_at IS NULL OR claimed_at <= ?)
      AND EXISTS (SELECT 1 FROM graph_trigger_health WHERE id = ? AND closed_at IS NULL)`)
      .run(at, active.id, delivery.role, expired, active.id).changes;
    if (!claimed) continue;
    const body = `[trigger-health] ${graphId} owner ${active.owner}; cause: ${active.cause}; action: ${active.action}; deadline: ${active.deadline_at}${delivery.role === 'overdue' ? '; overdue' : ''}`;
    try {
      let card: string | null = null;
      if (delivery.role !== REPAIR_ROLE) card = await post(delivery.recipient, body);
      else if (!repair?.({ graphId, owner: active.owner, firstAt: active.first_at, cause: active.cause })) throw new Error('not handed over this hour');
      db.query('UPDATE graph_trigger_health_delivery SET sent_at = ? WHERE health_id = ? AND role = ? AND claimed_at = ?')
        .run(at, active.id, delivery.role, at);
      if (!card) continue;
      // The overdue letter takes the place of the first one: an address never holds two open letters about one episode.
      if (delivery.role === 'overdue') db.query("UPDATE graph_trigger_letters SET due_at = ? WHERE graph_id = ? AND recipient = ? AND cause IS NULL AND due_at IS NULL").run(at, graphId, delivery.recipient);
      keepLetter(db, graphId, card, delivery.recipient, active.first_window ?? active.first_at, null);
    } catch {
      db.query('UPDATE graph_trigger_health_delivery SET claimed_at = NULL WHERE health_id = ? AND role = ? AND claimed_at = ?')
        .run(active.id, delivery.role, at);
    }
  }
}

interface MemoLaunch {
  rowid: number;
  result_fp: string | null;
  status: string;
  started_at: string;
  ended_at: string;
  graph_path: string;
  graph_hash: string | null;
  graph_mtime: number | null;
  memo_liveness?: string | null;
  /** The launch's recorded reason (graph run reason · lost/killed verdict) — the repeated-failure card's `· why:`. */
  error: string | null;
}

export function readMemoStreak(db: Database, graphId: string, k: number, capMs?: number, liveness?: string) {
  try {
    const finished = `SELECT rowid, result_fp, status, started_at, ended_at, graph_path, graph_hash, graph_mtime, error${liveness === undefined ? '' : ', memo_liveness'}
      FROM graph_trigger_launches WHERE graph_id = ? AND ended_at IS NOT NULL`;
    const order = 'ORDER BY started_at DESC, rowid DESC LIMIT ?';
    const recent = db.query<MemoLaunch, [string, number]>(`${finished} ${order}`)
      .all(graphId, capMs === undefined ? k : k + 1);
    const last = recent[0];
    if (!last?.result_fp) return null;
    const matches = (run: MemoLaunch) => run.result_fp === last.result_fp && run.status === last.status
      && (liveness === undefined || run.memo_liveness === liveness);
    const firstChange = recent.findIndex(run => !matches(run));
    let streak = firstChange < 0 ? recent.length : firstChange;
    if (streak < k) return null;
    const starts = recent.map(run => Date.parse(run.started_at));
    const gaps = starts.slice(1).map((start, i) => starts[i]! - start).sort((a, b) => a - b);
    const mid = Math.floor(gaps.length / 2);
    const interval = (gaps[mid]! + gaps[Math.floor((gaps.length - 1) / 2)]!) / 2;
    if (capMs !== undefined && !(interval > 0)) return null;

    // Each doubling beyond this count produces the same delay. Read only the remaining prefix.
    const saturation = capMs === undefined ? k : k - 1 + Math.ceil(Math.log2(capMs) - Math.log2(interval));
    if (firstChange < 0 && recent.length === k + 1 && saturation > streak) {
      const tail = recent.at(-1)!;
      const older = db.query<MemoLaunch, [string, string, number, number]>(
        `${finished} AND (started_at, rowid) < (?, ?) ${order}`)
        .iterate(graphId, tail.started_at, tail.rowid, saturation - streak);
      for (const run of older) {
        if (!matches(run)) break;
        streak++;
      }
    }
    return { last, streak, interval };
  } catch (error) { warnMemo(error); return null; }
}
