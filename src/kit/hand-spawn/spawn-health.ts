// HQ owns both the canary and the attempt totals. Never hold the shared health transaction across ssh.
import { Database } from 'bun:sqlite';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SpawnOutcome } from './live.js';

function transact<T>(root: string, f: (db: Database) => T): T {
  const dir = join(root, 'hand-spawn');
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'health.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000'); // SQLite lock contention only, independent of the spawn deadline
    return db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS builds(runtime TEXT, version TEXT, pid INTEGER, PRIMARY KEY(runtime,version));
        CREATE TABLE IF NOT EXISTS attempts(brain TEXT PRIMARY KEY, total INTEGER, successes INTEGER);`);
      return f(db);
    }).immediate();
  } finally { db.close(); }
}

export interface Canary { runtime: string; version: string; owner: string; lock: Database }

// Only the per-build lock spans SSH. SQLite releases it on process death, including
// across hosts on a shared filesystem supporting SQLite locks. Never unlink a lock file.
export function reserve(root: string, runtime: string, version: string, identity = { host: hostname(), pid: process.pid }): Canary | 'busy' | 'passed' {
  let lock: Database | undefined;
  try {
    return transact(root, db => {
      const row = db.query<{ pid: number | null }, [string, string]>(
        'SELECT pid FROM builds WHERE runtime=? AND version=?').get(runtime, version);
      if (row?.pid === null) return 'passed';
      const key = createHash('sha256').update(JSON.stringify([runtime, version])).digest('hex');
      lock = new Database(join(root, 'hand-spawn', key + '.sqlite'));
      try { lock.exec('BEGIN IMMEDIATE'); }
      catch (e) {
        if ((e as { code?: string }).code !== 'SQLITE_BUSY') throw e;
        lock.close();
        return 'busy';
      }
      if (!db.query("SELECT 1 FROM pragma_table_info('builds') WHERE name='owner'").get())
        db.exec('ALTER TABLE builds ADD COLUMN owner TEXT');
      const owner = identity.host + '/' + randomUUID();
      db.run('INSERT OR REPLACE INTO builds(runtime,version,pid,owner) VALUES (?,?,?,?)', [runtime, version, identity.pid, owner]);
      return { runtime, version, owner, lock };
    });
  } catch (e) { lock?.close(); throw e; }
}

export function finishAttempt(root: string, brain: string, outcome: SpawnOutcome, canary?: Canary) {
  try {
    transact(root, db => {
      const success = outcome === 'spawned' || outcome === 'spawned-no-claim';
      if (canary) db.run(`${outcome === 'spawned' ? 'UPDATE builds SET pid=NULL, owner=NULL' : 'DELETE FROM builds'}
        WHERE runtime=? AND version=? AND owner=?`, [canary.runtime, canary.version, canary.owner]);
      db.run(`INSERT INTO attempts VALUES (?,1,?) ON CONFLICT(brain) DO UPDATE SET
        total=total+1, successes=successes+excluded.successes`, [brain, Number(success)]);
    });
  } finally { canary?.lock.close(); }
}

export interface BrainHealth {
  total: number; successes: number; successRate: number | null;
  live: number | null; zeroSince: number | null; violated: boolean | null;
}

export function sampleBrains(root: string, counts: Record<string, number | null>, now: number,
  windowMs: number, previous?: { at: string; brains?: Record<string, BrainHealth> }): Record<string, BrainHealth> {
  const age = previous ? now - Date.parse(previous.at) : NaN;
  return transact(root, db => {
    const query = db.query<{ total: number; successes: number }, [string]>('SELECT total, successes FROM attempts WHERE brain=?');
    return Object.fromEntries(Object.entries(counts).map(([brain, live]) => {
      const { total, successes } = query.get(brain) ?? { total: 0, successes: 0 };
      const prior = age >= 0 && age < windowMs ? previous?.brains?.[brain] : undefined;
      const zeroSince = live === 0 ? prior?.zeroSince ?? now : null;
      return [brain, { total, successes, successRate: total ? successes / total : null, live, zeroSince,
        violated: live === null ? null : zeroSince !== null && now - zeroSince >= windowMs }];
    }));
  });
}
