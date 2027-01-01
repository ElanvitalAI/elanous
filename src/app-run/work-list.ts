import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type WorkItemStatus = 'pending' | 'claimed' | 'done' | 'failed';

export interface WorkItem {
  readonly id: number;
  readonly ownerId: string;
  readonly appSlug: string;
  readonly task: string;
  readonly payload: unknown;
  readonly idempotencyKey: string | null;
  readonly status: WorkItemStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly claimedBy: string | null;
  readonly claimedAt: number | null;
  readonly claimExpiresAt: number | null;
  readonly completedAt: number | null;
  readonly failedAt: number | null;
  readonly lastError: string | null;
  readonly createdAt: number;
}

export interface WorkListCounts {
  readonly remaining: number;
  readonly failed: number;
  readonly pending: number;
  readonly claimed: number;
  readonly done: number;
}

export interface OpenWorkListOptions {
  readonly dbPath: string;
  readonly ownerId?: string;
  readonly appSlug?: string;
  readonly defaultMaxAttempts?: number;
  readonly maxAttempts?: number;
  readonly defaultLeaseMs?: number;
  readonly claimTimeoutMs?: number;
  readonly now?: () => number;
}

export interface EnqueueWorkOptions {
  readonly idempotencyKey?: string;
  readonly maxAttempts?: number;
}

export interface AddWorkInput {
  readonly kind: string;
  readonly payload?: unknown;
  readonly dedupeKey?: string;
  readonly maxAttempts?: number;
  readonly now?: number;
}

export interface ClaimWorkOptions {
  readonly workerId?: string;
  readonly leaseMs?: number;
  readonly now?: number;
}

export interface CompleteWorkOptions {
  readonly workerId?: string;
  readonly now?: number;
}

export interface FailWorkOptions {
  readonly workerId?: string;
  readonly now?: number;
}

interface RawWorkRow {
  id: number;
  owner_id: string;
  app_slug: string;
  task: string;
  payload_json: string;
  idempotency_key: string | null;
  status: WorkItemStatus;
  attempts: number;
  max_attempts: number;
  claimed_by: string | null;
  claimed_at: number | null;
  claim_expires_at: number | null;
  completed_at: number | null;
  failed_at: number | null;
  last_error: string | null;
  created_at: number;
}

const VALID_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function toWorkItem(row: RawWorkRow): WorkItem {
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = null;
  }
  return {
    id: row.id,
    ownerId: row.owner_id,
    appSlug: row.app_slug,
    task: row.task,
    payload,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    claimedBy: row.claimed_by,
    claimedAt: row.claimed_at,
    claimExpiresAt: row.claim_expires_at,
    completedAt: row.completed_at,
    failedAt: row.failed_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

/** Durable, app-owned SQLite work list. Isolated per ownerId and appSlug; no external queue. */
export interface AppWorkList {
  readonly dbPath: string;
  readonly ownerId: string;
  readonly appSlug: string;
  enqueue(task: string, payload?: unknown, options?: EnqueueWorkOptions): WorkItem;
  claimNext(workerId: string, options?: { readonly leaseMs?: number; readonly now?: number }): WorkItem | null;
  markDone(id: number, workerId?: string): boolean;
  isDone(idOrKey: number | string): boolean;
  markFailed(id: number, error: string, options?: { readonly workerId?: string; readonly now?: number }): 'pending' | 'failed';
  counts(now?: number): WorkListCounts;
  listFailed(): WorkItem[];
  get(id: number): WorkItem | null;
  close(): void;
}

export function openAppWorkList(options: OpenWorkListOptions): AppWorkList {
  const { ownerId, appSlug } = options;
  if (typeof ownerId !== 'string' || typeof appSlug !== 'string' || !VALID_ID.test(ownerId) || !VALID_ID.test(appSlug)) {
    throw new Error('work list refused: invalid ownerId or appSlug');
  }
  const dbPath = resolve(options.dbPath);
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  // source: #65452 — keep the retry floor and fallback beside the queue's option normalization.
  const defaultMaxAttempts = Math.max(1, Math.floor(options.defaultMaxAttempts ?? 3));
  // source: #65452 — keep the lease floor and fallback beside the queue's option normalization.
  const defaultLeaseMs = Math.max(10, Math.floor(options.defaultLeaseMs ?? 30_000));
  const nowFn = options.now ?? Date.now;

  const db = new Database(dbPath, { create: true });
  try { chmodSync(dbPath, 0o600); } catch { /* ignore on platforms without chmod */ }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS work_list_meta (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      owner_id TEXT NOT NULL,
      app_slug TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS work_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL,
      app_slug TEXT NOT NULL,
      task TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      idempotency_key TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'done', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL,
      claimed_by TEXT,
      claimed_at INTEGER,
      claim_expires_at INTEGER,
      completed_at INTEGER,
      failed_at INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_work_items_idempotency
      ON work_items (owner_id, app_slug, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_work_items_status_created
      ON work_items (status, created_at, id);
  `);

  const existingMeta = db.query('SELECT owner_id, app_slug FROM work_list_meta WHERE singleton = 1').get() as { owner_id: string; app_slug: string } | null;
  if (existingMeta) {
    if (existingMeta.owner_id !== ownerId || existingMeta.app_slug !== appSlug) {
      db.close();
      throw new Error('work list refused: database belongs to a different owner or app');
    }
  } else {
    db.query('INSERT INTO work_list_meta (singleton, owner_id, app_slug) VALUES (1, ?, ?)').run(ownerId, appSlug);
  }

  const expireClaims = (now: number) => {
    db.query(`
      UPDATE work_items
      SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
          failed_at = CASE WHEN attempts >= max_attempts THEN ? ELSE failed_at END,
          last_error = CASE WHEN attempts >= max_attempts THEN COALESCE(last_error, 'claim expired after max attempts') ELSE last_error END,
          claimed_by = NULL,
          claimed_at = NULL,
          claim_expires_at = NULL
      WHERE owner_id = ? AND app_slug = ? AND status = 'claimed' AND claim_expires_at IS NOT NULL AND claim_expires_at <= ?
    `).run(now, ownerId, appSlug, now);
  };

  return {
    dbPath,
    ownerId,
    appSlug,

    enqueue(task, payload = null, opts = {}) {
      if (typeof task !== 'string' || !task.trim()) {
        throw new Error('work list refused: task is required');
      }
      const key = opts.idempotencyKey !== undefined ? String(opts.idempotencyKey) : null;
      if (key !== null && !key.trim()) {
        throw new Error('work list refused: idempotencyKey cannot be empty');
      }
      const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts ?? defaultMaxAttempts));
      const payloadJson = JSON.stringify(payload ?? null);
      const now = nowFn();

      const tx = db.transaction(() => {
        if (key !== null) {
          const found = db.query('SELECT * FROM work_items WHERE owner_id = ? AND app_slug = ? AND idempotency_key = ?').get(ownerId, appSlug, key) as RawWorkRow | null;
          if (found) return toWorkItem(found);
        }
        const info = db.query(`
          INSERT INTO work_items (owner_id, app_slug, task, payload_json, idempotency_key, status, attempts, max_attempts, created_at)
          VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)
        `).run(ownerId, appSlug, task.trim(), payloadJson, key, maxAttempts, now);
        const inserted = db.query('SELECT * FROM work_items WHERE id = ?').get(Number(info.lastInsertRowid)) as RawWorkRow;
        return toWorkItem(inserted);
      });
      return tx();
    },

    claimNext(workerId, opts = {}) {
      if (typeof workerId !== 'string' || !workerId.trim()) {
        throw new Error('work list refused: workerId is required');
      }
      const now = opts.now ?? nowFn();
      const leaseMs = Math.max(10, Math.floor(opts.leaseMs ?? defaultLeaseMs));

      const tx = db.transaction(() => {
        expireClaims(now);
        const next = db.query(`
          SELECT * FROM work_items
          WHERE owner_id = ? AND app_slug = ? AND status = 'pending'
          ORDER BY created_at ASC, id ASC
          LIMIT 1
        `).get(ownerId, appSlug) as RawWorkRow | null;
        if (!next) return null;
        const expiresAt = now + leaseMs;
        db.query(`
          UPDATE work_items
          SET status = 'claimed',
              attempts = attempts + 1,
              claimed_by = ?,
              claimed_at = ?,
              claim_expires_at = ?
          WHERE id = ? AND status = 'pending'
        `).run(workerId.trim(), now, expiresAt, next.id);
        const updated = db.query('SELECT * FROM work_items WHERE id = ?').get(next.id) as RawWorkRow;
        return toWorkItem(updated);
      });
      return tx.immediate();
    },

    markDone(id, workerId) {
      const now = nowFn();
      const tx = db.transaction(() => {
        expireClaims(now);
        const row = db.query('SELECT * FROM work_items WHERE id = ? AND owner_id = ? AND app_slug = ?').get(id, ownerId, appSlug) as RawWorkRow | null;
        if (!row) return false;
        if (row.status === 'done') return true;
        if (workerId && (row.status !== 'claimed' || row.claimed_by !== workerId)) return false;
        db.query(`
          UPDATE work_items
          SET status = 'done',
              completed_at = ?,
              claimed_by = NULL,
              claimed_at = NULL,
              claim_expires_at = NULL
          WHERE id = ?
        `).run(now, id);
        return true;
      });
      return tx();
    },

    isDone(idOrKey) {
      if (typeof idOrKey === 'number') {
        const row = db.query('SELECT status FROM work_items WHERE id = ? AND owner_id = ? AND app_slug = ?').get(idOrKey, ownerId, appSlug) as { status: WorkItemStatus } | null;
        return row?.status === 'done';
      }
      const row = db.query('SELECT status FROM work_items WHERE owner_id = ? AND app_slug = ? AND idempotency_key = ?').get(ownerId, appSlug, idOrKey) as { status: WorkItemStatus } | null;
      return row?.status === 'done';
    },

    markFailed(id, error, opts = {}) {
      const now = opts.now ?? nowFn();
      const message = String(error || 'unknown worker error').slice(0, 1024);
      const tx = db.transaction(() => {
        expireClaims(now);
        const row = db.query('SELECT * FROM work_items WHERE id = ? AND owner_id = ? AND app_slug = ?').get(id, ownerId, appSlug) as RawWorkRow | null;
        if (!row || row.status === 'done') return 'failed' as const;
        if (opts.workerId && (row.status !== 'claimed' || row.claimed_by !== opts.workerId)) {
          return row.status === 'failed' ? 'failed' : 'pending';
        }
        const exhausted = row.attempts >= row.max_attempts;
        const nextStatus = exhausted ? 'failed' : 'pending';
        db.query(`
          UPDATE work_items
          SET status = ?,
              failed_at = CASE WHEN ? = 'failed' THEN ? ELSE failed_at END,
              last_error = ?,
              claimed_by = NULL,
              claimed_at = NULL,
              claim_expires_at = NULL
          WHERE id = ?
        `).run(nextStatus, nextStatus, now, message, id);
        return nextStatus;
      });
      return tx();
    },

    counts(now?: number) {
      expireClaims(now ?? nowFn());
      const rows = db.query(`
        SELECT status, COUNT(*) as count
        FROM work_items
        WHERE owner_id = ? AND app_slug = ?
        GROUP BY status
      `).all(ownerId, appSlug) as Array<{ status: WorkItemStatus; count: number }>;
      let pending = 0;
      let claimed = 0;
      let done = 0;
      let failed = 0;
      for (const r of rows) {
        if (r.status === 'pending') pending = r.count;
        else if (r.status === 'claimed') claimed = r.count;
        else if (r.status === 'done') done = r.count;
        else if (r.status === 'failed') failed = r.count;
      }
      return { remaining: pending + claimed, failed, pending, claimed, done };
    },

    listFailed() {
      const rows = db.query(`
        SELECT * FROM work_items
        WHERE owner_id = ? AND app_slug = ? AND status = 'failed'
        ORDER BY failed_at DESC, id DESC
      `).all(ownerId, appSlug) as RawWorkRow[];
      return rows.map(toWorkItem);
    },

    get(id) {
      const row = db.query('SELECT * FROM work_items WHERE id = ? AND owner_id = ? AND app_slug = ?').get(id, ownerId, appSlug) as RawWorkRow | null;
      return row ? toWorkItem(row) : null;
    },

    close() {
      db.close();
    },
  };
}
