/**
 * SESSION-OWNED-TRIGGERS (0.4.3 P1 · RFC-ONE-RUNTIME §4c) —
 * Session-scoped triggers (`ScheduleWakeup`, `loop-scheduler`, TUI `/loop`) stored as canonical
 * `owner: session:<id>` rows inside `graph-trigger-registry.db` (`graph_trigger_registry` +
 * `session_trigger_payloads`). Driven by the single unified trigger tick — zero separate time engines.
 *
 * When a session ends (or is reaped as orphaned), every live `owner: session:<id>` row transitions
 * atomically to `stage = 'retired'` (tombstone — never ticked again).
 */
import type { Database } from 'bun:sqlite';
import { debug } from '../debug/log.js';
import { registerTrigger, setTriggerStage, type TriggerDecl, type TriggerStage } from './trigger-registry.js';

export const SESSION_OWNER_PREFIX = 'session:';
const SAFE_SEGMENT = /[^A-Za-z0-9._-]+/gu;

export type SessionTriggerKind = 'wakeup' | 'loop';

export interface RegisterSessionTriggerInput {
  readonly sessionId: string;
  readonly triggerId: string;
  readonly kind: SessionTriggerKind;
  readonly prompt: string;
  readonly dueAtMs: number;
  readonly intervalMs?: number;
  readonly expiresAtMs?: number;
  readonly idleRequired?: boolean;
  readonly now?: Date;
}

export interface SessionTriggerRow {
  readonly graphId: string;
  readonly owner: `session:${string}`;
  readonly sessionId: string;
  readonly triggerId: string;
  readonly kind: SessionTriggerKind;
  readonly prompt: string;
  readonly dueAtMs: number;
  readonly intervalMs: number | null;
  readonly expiresAtMs: number | null;
  readonly idleRequired: boolean;
  readonly pendingFire: boolean;
  readonly lastFiredAtMs: number | null;
  readonly fireCount: number;
  readonly stage: TriggerStage;
  readonly retiredReason: string | null;
}

export interface SessionTriggerFireResult {
  readonly opened: boolean;
  readonly reason?: string;
}

export interface SessionTriggerTickDeps {
  readonly now: () => Date;
  readonly isSessionIdle: (sessionId: string) => boolean;
  readonly fire: (row: SessionTriggerRow) => SessionTriggerFireResult | Promise<SessionTriggerFireResult>;
}

export interface SessionTriggerTickEvent {
  readonly graphId: string;
  readonly sessionId: string;
  readonly kind: SessionTriggerKind;
  readonly event: 'fired' | 'deferred-busy' | 'expired';
  readonly detail?: string;
}

export interface ReapSessionTriggersResult {
  readonly sessionId: string;
  readonly owner: `session:${string}`;
  readonly retiredIds: string[];
  readonly count: number;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(SAFE_SEGMENT, '-').replace(/^-+|-+$/gu, '');
  if (!cleaned) throw new Error(`invalid session trigger segment: ${JSON.stringify(raw)}`);
  return cleaned;
}

export function sessionTriggerOwner(sessionId: string): `session:${string}` {
  const id = sessionId.trim();
  if (!id) throw new Error('sessionId is required for a session-owned trigger');
  return `${SESSION_OWNER_PREFIX}${id}`;
}

export function parseSessionTriggerOwner(owner: string): string | null {
  if (!owner.startsWith(SESSION_OWNER_PREFIX)) return null;
  const id = owner.slice(SESSION_OWNER_PREFIX.length).trim();
  return id || null;
}

export function isSessionTriggerOwner(owner: string): boolean {
  return parseSessionTriggerOwner(owner) !== null;
}

export function sessionTriggerGraphId(kind: SessionTriggerKind, sessionId: string, triggerId: string): string {
  return `session.${kind}.${sanitizeSegment(sessionId)}.${sanitizeSegment(triggerId)}`;
}

export function ensureSessionTriggerSchema(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS session_trigger_payloads (
    graph_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    trigger_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    prompt TEXT NOT NULL,
    due_at_ms INTEGER NOT NULL,
    interval_ms INTEGER,
    expires_at_ms INTEGER,
    idle_required INTEGER NOT NULL DEFAULT 1,
    pending_fire INTEGER NOT NULL DEFAULT 0,
    last_fired_at_ms INTEGER,
    fire_count INTEGER NOT NULL DEFAULT 0,
    retired_reason TEXT,
    updated_at TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_trigger_session ON session_trigger_payloads(session_id)');
}

function mapRow(raw: Record<string, unknown>): SessionTriggerRow {
  const sessionId = String(raw.session_id);
  return {
    graphId: String(raw.graph_id),
    owner: sessionTriggerOwner(sessionId),
    sessionId,
    triggerId: String(raw.trigger_id),
    kind: raw.kind === 'loop' ? 'loop' : 'wakeup',
    prompt: String(raw.prompt),
    dueAtMs: Number(raw.due_at_ms),
    intervalMs: raw.interval_ms == null ? null : Number(raw.interval_ms),
    expiresAtMs: raw.expires_at_ms == null ? null : Number(raw.expires_at_ms),
    idleRequired: Number(raw.idle_required) !== 0,
    pendingFire: Number(raw.pending_fire) !== 0,
    lastFiredAtMs: raw.last_fired_at_ms == null ? null : Number(raw.last_fired_at_ms),
    fireCount: Number(raw.fire_count),
    stage: (raw.stage as TriggerStage) ?? 'live',
    retiredReason: raw.retired_reason == null ? null : String(raw.retired_reason),
  };
}

/** Register (or update/revive) one session-owned trigger row (`owner: session:<id>`) inside graph-trigger-registry.db. */
export function registerSessionTrigger(db: Database, input: RegisterSessionTriggerInput): SessionTriggerRow {
  ensureSessionTriggerSchema(db);
  const now = input.now ?? new Date();
  const at = now.toISOString();
  const owner = sessionTriggerOwner(input.sessionId);
  const graphId = sessionTriggerGraphId(input.kind, input.sessionId, input.triggerId);
  const decl: TriggerDecl = {
    graphId,
    file: `session://${input.kind}/${sanitizeSegment(input.sessionId)}`,
    owner,
    cron: '* * * * *',
    goal: { kind: 'ledger-line', path: 'session-trigger', contains: graphId },
    goalDeadlineMin: 1,
    maxAttempts: 1,
    backoffSec: [0],
    cutoverAfter: 0,
    staleAfterMin: 60,
  };
  registerTrigger(db, decl, { now, update: true });
  setTriggerStage(db, graphId, 'live', now);
  db.query(`INSERT INTO session_trigger_payloads (
      graph_id, session_id, trigger_id, kind, prompt, due_at_ms, interval_ms, expires_at_ms,
      idle_required, pending_fire, last_fired_at_ms, fire_count, retired_reason, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, NULL, ?)
    ON CONFLICT(graph_id) DO UPDATE SET
      prompt = excluded.prompt,
      due_at_ms = excluded.due_at_ms,
      interval_ms = excluded.interval_ms,
      expires_at_ms = excluded.expires_at_ms,
      idle_required = excluded.idle_required,
      pending_fire = 0,
      retired_reason = NULL,
      updated_at = excluded.updated_at`).run(
    graphId,
    input.sessionId.trim(),
    input.triggerId.trim(),
    input.kind,
    input.prompt,
    Math.floor(input.dueAtMs),
    input.intervalMs == null ? null : Math.floor(input.intervalMs),
    input.expiresAtMs == null ? null : Math.floor(input.expiresAtMs),
    input.idleRequired === false ? 0 : 1,
    at,
  );
  debug.log('loops.session-triggers', 'registered', { graphId, owner, kind: input.kind, dueAtMs: Math.floor(input.dueAtMs) });
  return getSessionTrigger(db, graphId)!;
}

export function getSessionTrigger(db: Database, graphId: string): SessionTriggerRow | null {
  ensureSessionTriggerSchema(db);
  const raw = db.query(`SELECT p.*, r.stage FROM session_trigger_payloads p
    JOIN graph_trigger_registry r ON r.graph_id = p.graph_id
    WHERE p.graph_id = ?`).get(graphId) as Record<string, unknown> | null;
  return raw ? mapRow(raw) : null;
}

export function listSessionTriggers(
  db: Database,
  opts: { readonly sessionId?: string; readonly includeRetired?: boolean } = {},
): SessionTriggerRow[] {
  ensureSessionTriggerSchema(db);
  const clauses: string[] = [];
  const params: string[] = [];
  if (opts.sessionId) {
    clauses.push('p.session_id = ?');
    params.push(opts.sessionId.trim());
  }
  if (!opts.includeRetired) clauses.push(`r.stage != 'retired'`);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.query(`SELECT p.*, r.stage FROM session_trigger_payloads p
    JOIN graph_trigger_registry r ON r.graph_id = p.graph_id
    ${where}
    ORDER BY p.due_at_ms ASC, p.graph_id ASC`).all(...params) as Record<string, unknown>[];
  return rows.map(mapRow);
}

/** Retire one session-owned trigger row (tombstone in graph_trigger_registry — never ticked again). */
export function retireSessionTrigger(db: Database, graphId: string, reason: string, now = new Date()): boolean {
  ensureSessionTriggerSchema(db);
  const changed = setTriggerStage(db, graphId, 'retired', now);
  db.query(`UPDATE session_trigger_payloads SET pending_fire = 0, retired_reason = ?, updated_at = ? WHERE graph_id = ?`)
    .run(reason, now.toISOString(), graphId);
  if (changed) debug.log('loops.session-triggers', 'retired', { graphId, reason });
  return changed;
}

/** Session end cleanup: retire EVERY live `owner: session:<id>` trigger row atomically. */
export function reapSessionTriggers(
  db: Database,
  sessionId: string,
  now = new Date(),
  reason = 'session-ended',
): ReapSessionTriggersResult {
  ensureSessionTriggerSchema(db);
  const id = sessionId.trim();
  const owner = sessionTriggerOwner(id);
  const at = now.toISOString();
  const live = listSessionTriggers(db, { sessionId: id, includeRetired: false });
  const retiredIds: string[] = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of live) {
      const updated = db.query(`UPDATE graph_trigger_registry SET stage = 'retired', updated_at = ? WHERE graph_id = ? AND stage != 'retired'`)
        .run(at, row.graphId).changes;
      if (updated === 1) {
        db.query(`UPDATE session_trigger_payloads SET pending_fire = 0, retired_reason = ?, updated_at = ? WHERE graph_id = ?`)
          .run(reason, at, row.graphId);
        retiredIds.push(row.graphId);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw error;
  }
  if (retiredIds.length > 0) {
    debug.log('loops.session-triggers', 'reaped-session', { sessionId: id, owner, reason, count: retiredIds.length, retiredIds });
  }
  return { sessionId: id, owner, retiredIds, count: retiredIds.length };
}

/** Sweep any dead/orphaned sessions whose live rows remain in `graph_trigger_registry`. */
export function reapOrphanedSessionTriggers(
  db: Database,
  isSessionAlive: (sessionId: string) => boolean,
  now = new Date(),
): { readonly reapedSessions: string[]; readonly retiredIds: string[] } {
  ensureSessionTriggerSchema(db);
  const live = listSessionTriggers(db, { includeRetired: false });
  const seenSessions = [...new Set(live.map((row) => row.sessionId))];
  const reapedSessions: string[] = [];
  const retiredIds: string[] = [];
  for (const sid of seenSessions) {
    if (isSessionAlive(sid)) continue;
    const res = reapSessionTriggers(db, sid, now, 'session-orphaned');
    if (res.count > 0) {
      reapedSessions.push(sid);
      retiredIds.push(...res.retiredIds);
    }
  }
  return { reapedSessions, retiredIds };
}

/** Single unified tick for all live session-owned triggers — zero separate time engines. */
export async function tickSessionTriggers(db: Database, deps: SessionTriggerTickDeps): Promise<SessionTriggerTickEvent[]> {
  ensureSessionTriggerSchema(db);
  const now = deps.now();
  const nowMs = now.getTime();
  const at = now.toISOString();
  const live = listSessionTriggers(db, { includeRetired: false });
  const events: SessionTriggerTickEvent[] = [];

  for (const row of live) {
    if (row.expiresAtMs !== null && nowMs >= row.expiresAtMs) {
      retireSessionTrigger(db, row.graphId, 'expired', now);
      events.push({ graphId: row.graphId, sessionId: row.sessionId, kind: row.kind, event: 'expired' });
      continue;
    }
    if (nowMs < row.dueAtMs && !row.pendingFire) continue;
    if (row.idleRequired && !deps.isSessionIdle(row.sessionId)) {
      db.query(`UPDATE session_trigger_payloads SET pending_fire = 1, updated_at = ? WHERE graph_id = ?`).run(at, row.graphId);
      events.push({ graphId: row.graphId, sessionId: row.sessionId, kind: row.kind, event: 'deferred-busy', detail: 'session-not-idle' });
      continue;
    }
    const result = await deps.fire(row);
    if (!result.opened) {
      db.query(`UPDATE session_trigger_payloads SET pending_fire = 1, updated_at = ? WHERE graph_id = ?`).run(at, row.graphId);
      events.push({ graphId: row.graphId, sessionId: row.sessionId, kind: row.kind, event: 'deferred-busy', ...(result.reason ? { detail: result.reason } : {}) });
      continue;
    }
    const nextCount = row.fireCount + 1;
    if (row.intervalMs !== null && row.intervalMs > 0) {
      const nextDueMs = nowMs + row.intervalMs;
      db.query(`UPDATE session_trigger_payloads SET pending_fire = 0, last_fired_at_ms = ?, fire_count = ?, due_at_ms = ?, updated_at = ? WHERE graph_id = ?`)
        .run(nowMs, nextCount, nextDueMs, at, row.graphId);
      if (row.expiresAtMs !== null && nextDueMs >= row.expiresAtMs) {
        retireSessionTrigger(db, row.graphId, 'expired', now);
      }
    } else {
      db.query(`UPDATE session_trigger_payloads SET pending_fire = 0, last_fired_at_ms = ?, fire_count = ?, updated_at = ? WHERE graph_id = ?`)
        .run(nowMs, nextCount, at, row.graphId);
      retireSessionTrigger(db, row.graphId, 'fired-oneshot', now);
    }
    events.push({ graphId: row.graphId, sessionId: row.sessionId, kind: row.kind, event: 'fired' });
  }
  return events;
}
