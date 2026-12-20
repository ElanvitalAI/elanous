import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readRailRows } from '../kit/stage-ledger/rail.js';
import { Database } from 'bun:sqlite';

const file = (root: string) => join(root, 'fleet-canary.sqlite');
export function canaryLedger(root: string) {
  const db = new Database(file(root), { create: true });
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS installs (installSha TEXT PRIMARY KEY, at TEXT, fact TEXT, request TEXT UNIQUE, started INTEGER);
    CREATE TABLE IF NOT EXISTS events (request TEXT PRIMARY KEY, installSha TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS pending (installSha TEXT, issue TEXT, row TEXT, PRIMARY KEY(installSha, issue));
    CREATE TABLE IF NOT EXISTS results (installSha TEXT, goal TEXT, row TEXT, PRIMARY KEY(installSha, goal))`);
  return db;
}

// Only a successful world install writes a SHA on the result itself. A request target is not evidence.
export function queueCanary(root: string, id: string, launchTimeoutSec = 0) {
  const result = readRailRows(root).find(r => r.id === id && r.phase === 'result');
  const sha = result?.meta?.target;
  if (result?.outcome !== 'done' || result.meta?.rc !== 0 || typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) return false;
  const db = canaryLedger(root);
  try {
    // A live SSH launch can outlast the ordinary SQLite busy timeout.
    if (launchTimeoutSec) db.exec(`PRAGMA busy_timeout=${launchTimeoutSec * 1000 + 5000}`);
    return db.transaction(() => {
      const fresh = db.query("INSERT OR IGNORE INTO installs VALUES (?, ?, 'fleet-bulk-hold', ?, 0)").run(sha, result.at, id);
      db.query('INSERT OR IGNORE INTO events VALUES (?, ?, ?)').run(id, sha, result.at);
      return !!fresh.changes || !!db.query('SELECT 1 FROM pending WHERE installSha=?').get(sha);
    }).immediate();
  } finally { db.close(); }
}

function held(db: Database) {
  const latest = db.query(`SELECT fact FROM events JOIN installs USING (installSha)
    ORDER BY events.at DESC, events.rowid DESC LIMIT 1`).get() as { fact: string } | null;
  return latest ? latest.fact !== 'fleet-canary-open' : !!db.query('SELECT 1 FROM installs').get();
}

// Keep the same SQLite writer lock as queueCanary until the synchronous dispatch returns.
export function launchIfOpen(root: string, launch: () => void) {
  const db = canaryLedger(root);
  try {
    return db.transaction(() => {
      if (held(db)) return false;
      launch();
      return true;
    }).immediate();
  } finally { db.close(); }
}

// Order by installation, not harvest. An unfinished run cannot clear a previous hold.
export function bulkHeld(root: string) {
  if (!existsSync(file(root))) return false;
  let db: Database | undefined;
  try {
    db = new Database(file(root), { readonly: true });
    return held(db);
  } catch { return true; } finally { db?.close(); }
}
