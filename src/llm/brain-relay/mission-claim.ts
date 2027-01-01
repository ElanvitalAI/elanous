import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { runtimeRoot } from '../../instance/cli-bin.js';

/** How often a worker says that it lives, and how long HQ waits for a silent one. Read beside this code (`shipped`), in a checkout and in an
 *  installed package: ELANOUS_RUNTIME_ROOT may name another version, which does not know these two values. */
export function missionClaimTimes(): { renewMs: number; silentMs: number } {
  const p = parse(readFileSync(join(runtimeRoot.shipped(), 'graphs', 'policies', 'mission-hq-relay.yaml'), 'utf8'));
  const renew = p?.claim_renew_sec, silent = p?.claim_silent_sec;
  if (!Number.isSafeInteger(renew) || renew <= 0 || !Number.isSafeInteger(silent) || silent <= renew) throw new Error('mission-hq-relay: invalid claim_renew_sec or claim_silent_sec');
  return { renewMs: renew * 1000, silentMs: silent * 1000 };
}

type ClaimTable = 'mission_claim' | 'claims';

/** Opens a claim table and gives an older one its `seen` column. A row without a time is a silent one. */
export function openClaims(path: string, table: ClaimTable, columns: string): Database {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (${columns}, seen INTEGER, PRIMARY KEY(goal, branch))`);
    const hasSeen = () => db.query(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = 'seen'`).get() !== null;
    if (!hasSeen()) {
      try { db.exec(`ALTER TABLE ${table} ADD COLUMN seen INTEGER`); }
      catch (error) { if (!hasSeen()) throw error; } // another process added it in the same moment
    }
    return db;
  } catch (error) { db.close(); throw error; }
}

/**
 * The one rule of both claim doors. A claim lives as long as its worker says so: asking again with the same owner renews it, and one
 * that was silent for `silentMs` by this computer's clock goes to the next who asks. One write statement, so of two who ask in the same
 * moment, in any process, one wins. False = another living owner has it.
 */
export function takeClaim(db: Database, table: ClaimTable, goal: string, branch: string, owner: Readonly<Record<string, string>>, now: number, silentMs: number): boolean {
  const names = Object.keys(owner);
  return db.query(`INSERT INTO ${table}(goal, branch, ${names.join(', ')}, seen) VALUES(?, ?, ${names.map(() => '?').join(', ')}, ?)
    ON CONFLICT(goal, branch) DO UPDATE SET ${[...names, 'seen'].map(name => `${name} = excluded.${name}`).join(', ')}
    WHERE (${names.map(name => `${table}.${name} = excluded.${name}`).join(' AND ')}) OR ${table}.seen IS NULL OR ${table}.seen <= ?`)
    .run(goal, branch, ...Object.values(owner), now, now - silentMs).changes === 1;
}

/** The worker's own claim. `*` came from workers that did not know their goal or branch: it is never stored and blocks nothing. */
export function missionClaim(path: string, action: 'acquire' | 'release', goal: string, branch: string, owner: string,
  now = Date.now(), silentMs = missionClaimTimes().silentMs): boolean {
  if (goal === '*' || branch === '*') return true;
  const db = openClaims(path, 'mission_claim', 'goal TEXT NOT NULL, branch TEXT NOT NULL, owner TEXT NOT NULL');
  try {
    return action === 'acquire' ? takeClaim(db, 'mission_claim', goal, branch, { owner }, now, silentMs)
      : db.query('DELETE FROM mission_claim WHERE goal = ? AND branch = ? AND owner = ?').run(goal, branch, owner).changes === 1;
  } finally { db.close(); }
}
