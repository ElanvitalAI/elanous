// Shared across resident agents and processes using the same state root. A successful or
// partially failed hand action remains reserved for one minute so another observer's
// stale snapshot cannot immediately undo it. A dead owner expires; live owners renew.
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from 'yaml';

function leasePolicy(): { active: number; quiet: number; renew: number } {
  const p = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/hand-action-lease.yaml'), 'utf8'));
  const { active_ms: active, quiet_ms: quiet, renew_ms: renew } = p ?? {};
  if (![active, quiet, renew].every(n => Number.isSafeInteger(n) && n > 0) || renew >= active) {
    throw new Error('invalid hand action lease policy');
  }
  return { active, quiet, renew };
}

export async function withHandActionLease<T>(root: string, seat: string, now: Date, action: () => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false; reason: string }> {
  let db: Database | undefined;
  let policy: ReturnType<typeof leasePolicy>;
  const token = randomUUID();
  const key = seat.trim().toUpperCase();
  const started = Date.now();
  const clock = () => now.getTime() + Math.max(0, Date.now() - started);
  try {
    if (!key || !Number.isFinite(now.getTime())) throw new Error('invalid hand or time');
    policy = leasePolicy();
    mkdirSync(root, { recursive: true });
    db = new Database(join(root, 'hand-action-leases.sqlite'), { create: true });
    db.exec('PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS leases (seat TEXT PRIMARY KEY, token TEXT NOT NULL, expires INTEGER NOT NULL)');
    const result = db.query(`INSERT INTO leases (seat, token, expires) VALUES (?, ?, ?)
      ON CONFLICT(seat) DO UPDATE SET token = excluded.token, expires = excluded.expires WHERE leases.expires <= ?`)
      .run(key, token, clock() + policy.active, clock());
    if (result.changes !== 1) { db.close(); return { acquired: false, reason: `${key}: hand action lease is held` }; }
  } catch (error) {
    db?.close();
    return { acquired: false, reason: `${key}: hand action lease unavailable: ${String(error)}` };
  }
  const leaseDb = db;
  const renew = setInterval(() => {
    try { leaseDb.query('UPDATE leases SET expires = ? WHERE seat = ? AND token = ?').run(clock() + policy.active, key, token); }
    catch { /* the existing expiry still bounds recovery */ }
  }, policy.renew);
  try {
    return { acquired: true, value: await action() };
  } finally {
    clearInterval(renew);
    try { leaseDb.query('UPDATE leases SET expires = ? WHERE seat = ? AND token = ?').run(clock() + policy.quiet, key, token); }
    finally { leaseDb.close(); }
  }
}
