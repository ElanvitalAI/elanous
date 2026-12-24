import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CostLedger, CostReceipt } from '../kit/provider-pick/resolve.js';

/** Local calendar day, evaluated when a reservation is made, not when the film starts. */
export function scheduledLocalDay(now: Date): string {
  if (!Number.isFinite(now.getTime())) throw Error('Invalid clock');
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Shared durable ledger. Every mutation uses SQLite's cross-process write lock. */
export function openScheduledDailyLedger(stateRoot: string, now: () => Date = () => new Date()) {
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  const path = join(stateRoot, 'scheduled-product-daily.sqlite');
  const db = new Database(path, { create: true });
  try {
    chmodSync(path, 0o600);
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
    db.exec(`CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, estimate REAL NOT NULL CHECK(estimate >= 0),
      actual REAL CHECK(actual IS NULL OR actual >= 0), settled INTEGER NOT NULL CHECK(settled IN (0,1))
    ) STRICT`);
    const integrity = db.query('PRAGMA quick_check').get() as { quick_check?: string } | null;
    if (integrity?.quick_check !== 'ok') throw Error('Damaged daily spending record');
    const rows = db.query('SELECT id, day, estimate, actual, settled FROM reservations').all() as Array<{ id: unknown; day: unknown; estimate: unknown; actual: unknown; settled: unknown }>;
    if (rows.some(r => typeof r.id !== 'string' || !r.id || typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)
      || typeof r.estimate !== 'number' || !Number.isFinite(r.estimate) || r.estimate < 0
      || (r.actual !== null && (typeof r.actual !== 'number' || !Number.isFinite(r.actual) || r.actual < 0))
      || (r.settled !== 0 && r.settled !== 1))) throw Error('Damaged daily spending record');
    const total = (day: string): number => {
      const result = db.query('SELECT COALESCE(SUM(COALESCE(actual, estimate)), 0) AS total FROM reservations WHERE day = ?').get(day) as { total: number };
      if (!Number.isFinite(result.total) || result.total < 0) throw Error('Damaged daily spending record');
      return result.total;
    };
    return {
      spent: () => total(scheduledLocalDay(now())),
      reserve: (row: CostReceipt, limit: number) => {
        if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(row.estimate) || row.estimate < 0) throw Error('Invalid daily limit');
        db.transaction(() => {
          const day = scheduledLocalDay(now());
          if (total(day) + row.estimate > limit + Number.EPSILON * Math.max(1, limit) * 4) throw Error('Daily limit reached');
          db.query('INSERT INTO reservations (id, day, estimate, actual, settled) VALUES (?, ?, ?, NULL, 0)').run(row.callId, day, row.estimate);
        }).immediate();
      },
      finish: (id: string, actual: number | null) => {
        if (actual !== null && (!Number.isFinite(actual) || actual < 0)) throw Error('Invalid actual cost');
        const changed = db.query('UPDATE reservations SET actual = ?, settled = 1 WHERE id = ? AND settled = 0').run(actual, id);
        if (changed.changes !== 1) throw Error('Missing daily reservation');
      },
      close: () => db.close(),
    };
  } catch (error) { db.close(); throw error; }
}

/** The shared reservation is written before the episode reservation and before any outside call. */
export function scheduledDailyCostLedger(episode: CostLedger, stateRoot: string, now: () => Date, authorize: () => number | undefined): CostLedger {
  return {
    async reserve(row) {
      const limit = authorize();
      if (limit === undefined) throw Error('Scheduled spending is not confirmed');
      const daily = openScheduledDailyLedger(stateRoot, now);
      try { daily.reserve(row, limit); } finally { daily.close(); }
      await episode.reserve(row);
    },
    async finish(id, actual, artifact) {
      const daily = openScheduledDailyLedger(stateRoot, now);
      try { daily.finish(id, actual); } finally { daily.close(); }
      await episode.finish(id, actual, artifact);
    },
  };
}
