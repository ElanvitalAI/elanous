/**
 * TRIGGER-TICK-LOCK-SPIRAL (대표 12-08 P0) — the registry tick can no longer stop every loop graph for hours.
 *
 * S: 12-08 09:04 KST → 16:2x every `eln loop trigger tick` ended in «database is locked». graph-trigger-registry.db was a
 *    250 MB rollback-journal file (fires 183k · launches 136k · bindings 180k rows, no retention). Overlapping crontab ticks
 *    (*\/2, no single-flight) plus run-launch children kept read locks, so each write waited busy_timeout (5 s) and threw.
 *    The dispatch binding threw after the fire row was claimed → the row stayed `running` with no run id (1,890 orphans);
 *    the next tick walked the orphans too → longer ticks → more overlap. guardian-spot-workers · spot-watch · stage-slots ·
 *    vm-roster · gate-desk all stopped with it; reclaimed spot hosts were never replaced.
 * C: one full pass per state root at a time, readers that never block the writer, a bounded ledger, and a stuck tick that is
 *    a recognised antigen with an exact first aid — not a human with `kill`.
 * A: this module = the registry pragmas (WAL ⊕ busy timeout from YAML) ⊕ the full-pass tick lock (an exclusive SQLite lock on
 *    a tiny lock db: held by the kernel for the holder's lifetime, released when it dies — no file takeover race) ⊕ the
 *    holder card beside it (pid · pid start · at) ⊕ the stale-holder first aid hook (antigen `loops.trigger-tick.stale`) ⊕
 *    the retention pass (batched short transactions · newest row per trigger and open windows kept).
 *
 * 세 얼굴: 관측 = loop-log line per tick (`skipped: overlap` · `staleLock` · `pruned`) ⊕ immune memory row (ELAN-HEMATO-IMMUNE
 *          §4.5) / 판단 근거 = graphs/policies/trigger-registry.yaml `tick_guard:` ⊕ immune.yaml `antigens[loops.trigger-tick.stale]`
 *          / 수복과 인계 = overlap → skip (the holder finishes) · stale holder → exact-PID stop, then the lock is taken only
 *          once the kernel released it (the holder is really gone) · a Treg refusal or a holder that survives the stop leaves
 *          the lock with it and records why.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface TickGuardPolicy {
  busyTimeoutMs: number;
  lockStaleSec: number;
  stopGraceSec: number;
  retentionKeepDays: number;
  retentionBatchRows: number;
}

const PACKAGE_ROOT = resolve(import.meta.dir, '../..');
const policyPath = (root = PACKAGE_ROOT) => join(root, 'graphs', 'policies', 'trigger-registry.yaml');

/** Pure: the trigger-registry pack text → its `tick_guard:` block. Throws on a missing or non-positive value. */
export function parseTickGuardPolicy(text: string): TickGuardPolicy {
  const block = ((parseYaml(text) ?? {}) as { tick_guard?: Record<string, unknown> }).tick_guard;
  if (!block || typeof block !== 'object') throw new Error('trigger-registry policy: tick_guard block is required');
  const n = (k: string): number => {
    const v = block[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`trigger-registry policy: tick_guard.${k} must be a positive number`);
    return v;
  };
  return { busyTimeoutMs: Math.round(n('busy_timeout_ms')), lockStaleSec: n('lock_stale_sec'), stopGraceSec: n('stop_grace_sec'),
    retentionKeepDays: n('retention_keep_days'), retentionBatchRows: Math.round(n('retention_batch_rows')) };
}

let cached: TickGuardPolicy | undefined;
export function tickGuardPolicy(root?: string): TickGuardPolicy {
  if (root) return parseTickGuardPolicy(readFileSync(policyPath(root), 'utf8'));
  return cached ??= parseTickGuardPolicy(readFileSync(policyPath(), 'utf8'));
}

/**
 * Every connection to the registry db: bounded lock wait first, then WAL (persistent in the file — readers no longer block the
 * writer's commit). Switching needs a moment with no other connection; a busy switch is retried by the next opener.
 */
export function applyRegistryPragmas(db: Database, policy: Pick<TickGuardPolicy, 'busyTimeoutMs'> = tickGuardPolicy()): string {
  db.exec(`PRAGMA busy_timeout = ${policy.busyTimeoutMs}`); // the switch below waits this long for other connections
  const read = () => (db.query('PRAGMA journal_mode').get() as { journal_mode?: string } | null)?.journal_mode ?? 'unknown';
  try {
    const mode = read();
    if (mode === 'wal' || mode === 'memory') return mode;
    db.exec('PRAGMA journal_mode = WAL');
  } catch { /* another connection kept the file busy past the wait — reported below, the next opener switches it */ }
  try { return read(); } catch { return 'unknown'; }
}

/** The journal mode a full tick ran under — `wal` is the safe one; anything else is named on the tick's loop-log line. */
export function registryJournalMode(db: Database): string {
  try { return (db.query('PRAGMA journal_mode').get() as { journal_mode?: string } | null)?.journal_mode ?? 'unknown'; } catch { return 'unknown'; }
}

// ── full-pass tick lock ────────────────────────────────────────────────────────────────────────────────────────────────

export interface TickLockHolder { pid: number; pidStartedAt: string | null; at: string }
export interface TickLockProcess {
  /** Start time of a live pid (ms) or null when gone. */
  startMs: (pid: number) => number | null;
  /** The pid's command line, or null when gone. */
  command: (pid: number) => string | null;
  /** Exact-PID stop: signals only while the pid still has `expectedStartMs` (re-read immediately before each signal). */
  kill: (pid: number, expectedStartMs: number) => void;
  toleranceMs: number;
}
/** `stillHolding` re-reads the card right before the signal: the card is removed BEFORE a release, so a card that still names
 *  this exact holder means it still holds the lock (a holder that let go in between is never signalled). */
export type StaleFirstAid = (holder: TickLockHolder, ageSec: number, stillHolding: () => boolean) => { stopped: boolean; detail: string };
export type TickLockResult =
  | { acquired: true; release: () => void; took?: { holder: TickLockHolder; why: string; firstAid?: string } }
  | { acquired: false; holder: TickLockHolder | null; ageSec: number; why: string };

/** The kernel-held lock (a tiny SQLite db in its own file) ⊕ the holder card the next tick reads. */
export const tickLockPath = (stateRoot: string): string => join(stateRoot, 'loops', 'trigger-tick.lock.sqlite');
export const tickHolderPath = (stateRoot: string): string => join(stateRoot, 'loops', 'trigger-tick.holder.json');

function readHolder(path: string): TickLockHolder | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<TickLockHolder>;
    if (typeof raw.pid !== 'number' || !Number.isSafeInteger(raw.pid) || raw.pid <= 0 || typeof raw.at !== 'string') return null;
    return { pid: raw.pid, pidStartedAt: typeof raw.pidStartedAt === 'string' ? raw.pidStartedAt : null, at: raw.at };
  } catch { return null; }
}

/** The holder is this exact process (same pid AND same start time) and still a tick. */
export function holderAlive(holder: TickLockHolder, proc: TickLockProcess): boolean {
  // Identity = pid ⊕ recorded start time ⊕ command. No recorded start = no identity: never treated as stoppable.
  if (!holder.pidStartedAt) return false;
  const recorded = Date.parse(holder.pidStartedAt);
  const started = proc.startMs(holder.pid);
  if (started === null || !Number.isFinite(recorded) || Math.abs(started - recorded) > proc.toleranceMs) return false;
  const cmd = proc.command(holder.pid);
  return cmd !== null && /\bloop\s+trigger\s+tick\b/.test(cmd);
}

/** Try the exclusive lock once; `waitMs` = how long to wait for a holder that is going away. Null = held by someone else. */
function tryExclusive(path: string, waitMs: number): Database | null {
  const db = new Database(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.round(waitMs))}`);
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch {
    db.close();
    return null;
  }
}

/**
 * Take the full-pass tick lock. The lock is an exclusive SQLite transaction on its own small file: two takers cannot both win,
 * and a holder that dies (crash · KILL) releases it in the kernel — no takeover of a file. Overlap with a live, fresh holder →
 * not acquired (the caller skips and records). A live holder older than `lock_stale_sec` is the antigen loops.trigger-tick.stale:
 * the first aid stops it, and the lock is taken only if the kernel then releases it within `stopWaitMs`.
 */
export function acquireTickLock(stateRoot: string, opts: { now: Date; self: TickLockHolder; policy: Pick<TickGuardPolicy, 'lockStaleSec'>;
  proc: TickLockProcess; firstAid?: StaleFirstAid; stopWaitMs?: number }): TickLockResult {
  const path = tickLockPath(stateRoot);
  const card = tickHolderPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const won = (lock: Database, took?: { holder: TickLockHolder; why: string; firstAid?: string }): TickLockResult => {
    writeFileSync(card, `${JSON.stringify(opts.self)}\n`);
    let released = false;
    return { acquired: true, ...(took ? { took } : {}), release: () => {
      if (released) return;
      released = true;
      // The card goes BEFORE the lock: a card on disk always names the process holding the lock right now (or a dead one —
      // never stoppable), so a contender can never signal a previous holder that already let go.
      const now = readHolder(card);
      if (now && now.pid === opts.self.pid && now.at === opts.self.at) { try { unlinkSync(card); } catch { /* already gone */ } }
      try { lock.exec('ROLLBACK'); } catch { /* already ended */ }
      lock.close();
    } };
  };
  const first = tryExclusive(path, 0);
  if (first) {
    // A card left behind = its holder died while holding (a clean release removes the card first).
    const previous = readHolder(card);
    return won(first, previous && previous.pid !== opts.self.pid ? { holder: previous, why: 'previous-holder-died' } : undefined);
  }
  const holder = readHolder(card);
  // Held, but no card yet (the new holder is between lock and card), an unreadable card, or a card naming a process that is
  // no longer that tick: never stop what cannot be identified; skip this tick and say so.
  if (!holder || !holderAlive(holder, opts.proc)) return { acquired: false, holder, ageSec: 0, why: 'held-unidentified' };
  const ageSec = Math.max(0, (opts.now.getTime() - Date.parse(holder.at)) / 1000);
  if (!(ageSec >= opts.policy.lockStaleSec)) return { acquired: false, holder, ageSec, why: 'overlap' };
  const stillHolding = () => {
    const now = readHolder(card);
    return !!now && now.pid === holder.pid && now.at === holder.at && now.pidStartedAt === holder.pidStartedAt && holderAlive(now, opts.proc);
  };
  const aid = opts.firstAid?.(holder, ageSec, stillHolding) ?? { stopped: false, detail: 'no first aid wired' };
  if (!aid.stopped) return { acquired: false, holder, ageSec, why: `stale-holder-kept: ${aid.detail}` };
  const after = tryExclusive(path, opts.stopWaitMs ?? 5_000);
  if (!after) return { acquired: false, holder, ageSec, why: `stale-holder-still-holds: ${aid.detail}` };
  return won(after, { holder, why: 'stale-holder-stopped', firstAid: aid.detail });
}

// ── retention ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PruneResult { fires: number; launches: number; bindings: number; cutoff: string }

const TERMINAL_FIRES = "('done','exception','stale-skipped','memo-skipped')";

/**
 * Delete terminal history older than `retention_keep_days`, at most `retention_batch_rows` per table, each table in its own short
 * transaction. The newest fire and launch of every trigger stay (status reads use them), and so does every open window. A
 * binding goes only once its fire row is gone (pruned here) and no launch uses its run id.
 */
export function pruneTriggerLedger(db: Database, now: Date, policy: Pick<TickGuardPolicy, 'retentionKeepDays' | 'retentionBatchRows'>): PruneResult {
  const cutoff = new Date(now.getTime() - policy.retentionKeepDays * 86_400_000).toISOString();
  const limit = policy.retentionBatchRows;
  const has = (table: string) => !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const run = (sql: string, ...params: Array<string | number>) => db.transaction(() => db.query(sql).run(...params).changes).immediate();
  const fires = has('graph_trigger_fires') ? run(`DELETE FROM graph_trigger_fires WHERE rowid IN (
      SELECT f.rowid FROM graph_trigger_fires f WHERE f.window < ? AND f.status IN ${TERMINAL_FIRES}
        AND f.window < (SELECT MAX(g.window) FROM graph_trigger_fires g WHERE g.graph_id = f.graph_id) LIMIT ?)`, cutoff, limit) : 0;
  const launches = has('graph_trigger_launches') ? run(`DELETE FROM graph_trigger_launches WHERE rowid IN (
      SELECT l.rowid FROM graph_trigger_launches l WHERE l.started_at < ? AND l.status != 'running'
        AND l.started_at < (SELECT MAX(m.started_at) FROM graph_trigger_launches m WHERE m.graph_id = l.graph_id) LIMIT ?)`, cutoff, limit) : 0;
  // Trigger bindings only (`cron:` / `condition:` ids · dedupe key = `<window ISO>#<attempt>[~n]`): the fire row of that window
  // is gone, no launch row carries the run id, no live lease.
  const bindings = has('graph_trigger_dispatch_leases') && has('graph_trigger_fires') ? run(`DELETE FROM graph_trigger_dispatch_leases WHERE rowid IN (
      SELECT b.rowid FROM graph_trigger_dispatch_leases b WHERE (b.trigger_id LIKE 'cron:%' OR b.trigger_id LIKE 'condition:%')
        AND b.dedupe_key GLOB '[0-9][0-9][0-9][0-9]-*' AND b.dedupe_key < ?
        AND (b.dispatch_lease_expires_at IS NULL OR b.dispatch_lease_expires_at < ?)
        AND NOT EXISTS (SELECT 1 FROM graph_trigger_fires f WHERE f.graph_id = b.graph_id AND f.window = substr(b.dedupe_key, 1, instr(b.dedupe_key, '#') - 1))
        ${has('graph_trigger_launches') ? 'AND NOT EXISTS (SELECT 1 FROM graph_trigger_launches l WHERE l.run_id = b.run_id)' : ''}
      LIMIT ?)`, cutoff, now.getTime(), limit) : 0;
  return { fires, launches, bindings, cutoff };
}
