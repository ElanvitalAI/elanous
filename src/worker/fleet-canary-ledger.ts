import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readRailRows } from '../kit/stage-ledger/rail.js';
import { Database } from 'bun:sqlite';

const file = (root: string) => join(root, 'fleet-canary.sqlite');
export function canaryLedger(root: string) {
  const db = new Database(file(root), { create: true });
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS installing (request TEXT PRIMARY KEY, installSha TEXT);
    CREATE TABLE IF NOT EXISTS installs (installSha TEXT PRIMARY KEY, at TEXT, fact TEXT, request TEXT UNIQUE, started INTEGER);
    CREATE TABLE IF NOT EXISTS events (request TEXT PRIMARY KEY, installSha TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS pending (installSha TEXT, issue TEXT, row TEXT, PRIMARY KEY(installSha, issue));
    CREATE TABLE IF NOT EXISTS results (installSha TEXT, goal TEXT, row TEXT, PRIMARY KEY(installSha, goal));
    CREATE TABLE IF NOT EXISTS decisions (installSha TEXT PRIMARY KEY, by TEXT, reason TEXT, at TEXT)`);
  return db;
}

// The rail log and SQLite cannot commit together. Fence dispatch before changing
// hosts, then replace this fence with the verified event under the same writer lock.
export function fenceRailInstall(root: string, id: string, sha: string, timeoutSec: number) {
  const db = canaryLedger(root);
  try {
    db.exec(`PRAGMA busy_timeout=${timeoutSec * 1000 + 5000}`);
    db.query('INSERT INTO installing VALUES (?, ?)').run(id, sha);
  } finally { db.close(); }
}

export function cancelRailFence(root: string, id: string) {
  const db = canaryLedger(root);
  try { db.query('DELETE FROM installing WHERE request=?').run(id); }
  finally { db.close(); }
}

// Called under the rail lock. A crash before the result row requires fresh
// host verification. A committed result can finish its interrupted handoff.
export function resumeRailInstall(root: string, sha: string, timeoutSec: number) {
  if (!existsSync(file(root))) return;
  const db = canaryLedger(root);
  try {
    const fence = db.query('SELECT request FROM installing WHERE installSha=? ORDER BY rowid DESC LIMIT 1')
      .get(sha) as { request: string } | null;
    if (fence) {
      queueCanary(root, fence.request, timeoutSec);
      if (db.query('SELECT 1 FROM installing WHERE request=?').get(fence.request)) return { reverify: true };
    }
    const event = db.query(`SELECT events.request FROM events JOIN installs USING (installSha) WHERE installSha=?
      AND NOT EXISTS (SELECT 1 FROM results WHERE installSha=?)
      ORDER BY events.at DESC, events.rowid DESC LIMIT 1`).get(sha, sha) as { request: string } | null;
    if (event) return { request: event.request };
  } finally { db.close(); }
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
      // A newer verified graph install supersedes abandoned attempts.
      db.query('DELETE FROM installing WHERE rowid <= (SELECT rowid FROM installing WHERE request=? AND installSha=?)').run(id, sha);
      return !!fresh.changes || !!db.query('SELECT 1 FROM pending WHERE installSha=?').get(sha);
    }).immediate();
  } finally { db.close(); }
}

function held(db: Database) {
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='installing'").get()
    && db.query('SELECT 1 FROM installing').get()) return true;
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

export async function launchCanary(stateRoot: string, id: string) {
  const { spawnElanous } = await import('../instance/spawn-elanous.js');
  const child = spawnElanous(['rail', 'canary', id], { stateDir: stateRoot, detached: true, stdio: 'ignore' });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
