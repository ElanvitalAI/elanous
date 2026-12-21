import { canaryPolicy } from '../kit/pr-steward/fleet-canary.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { readRailWatch } from '../land-graph/rail-watch.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readRailRows } from '../kit/stage-ledger/rail.js';
import { Database } from 'bun:sqlite';

const file = (root: string) => join(root, 'fleet-canary.sqlite');
export function canaryLedger(root: string) {
  const db = new Database(file(root), { create: true });
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS installing (request TEXT PRIMARY KEY, installSha TEXT);
    CREATE TABLE IF NOT EXISTS probes (request TEXT PRIMARY KEY, row TEXT);
    CREATE TABLE IF NOT EXISTS fences (request TEXT, host TEXT, expires INTEGER, PRIMARY KEY(request,host));
    CREATE TABLE IF NOT EXISTS installs (installSha TEXT PRIMARY KEY, at TEXT, fact TEXT, request TEXT UNIQUE, started INTEGER);
    CREATE TABLE IF NOT EXISTS events (request TEXT PRIMARY KEY, installSha TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS pending (installSha TEXT, issue TEXT, row TEXT, PRIMARY KEY(installSha, issue));
    CREATE TABLE IF NOT EXISTS results (installSha TEXT, goal TEXT, row TEXT, PRIMARY KEY(installSha, goal));
    CREATE TABLE IF NOT EXISTS decisions (installSha TEXT PRIMARY KEY, by TEXT, reason TEXT, at TEXT)`);
  return db;
}

// The request marker supports interrupted handoff. Only a nonempty host fences dispatch.
export function fenceRailInstall(root: string, id: string, sha: string, timeoutSec: number) {
  const db = canaryLedger(root);
  try {
    db.exec(`PRAGMA busy_timeout=${timeoutSec * 1000 + 5000}`);
    db.transaction(() => {
      db.query('INSERT INTO installing VALUES (?, ?)').run(id, sha);
      fence(db, root, id, '');
    }).immediate();
  } finally { db.close(); }
}

export const hostKey = (host: string) => host.toLowerCase().split('.')[0]!;
function fence(db: Database, root: string, id: string, host: string) {
  const until = Date.now() + opsNumber('fleet-canary.yaml#bulk_open.fence_min', root) * 60_000;
  db.query('INSERT OR REPLACE INTO fences VALUES (?,?,?)').run(id, hostKey(host), until);
}
export function hostFence(root: string, id: string, host: string, active: boolean) {
  const db = canaryLedger(root);
  try {
    if (active) fence(db, root, id, host);
    else db.query('DELETE FROM fences WHERE request=? AND host=?').run(id, hostKey(host));
  } finally { db.close(); }
}
export async function installingHost<T>(root: string, id: string, host: string, install: () => Promise<T>) {
  hostFence(root, id, host, true);
  try { return await install(); } finally { hostFence(root, id, host, false); }
}
export function installingHosts(root: string) {
  const hosts = new Set<string>();
  if (!existsSync(file(root))) return hosts;
  const db = canaryLedger(root);
  try {
    for (const [host] of db.query("SELECT host FROM fences WHERE host!='' AND expires>?").values(Date.now()))
      hosts.add(String(host));
    return hosts;
  } finally { db.close(); }
}

export function cancelRailFence(root: string, id: string) {
  const db = canaryLedger(root);
  try { db.transaction(() => {
    db.query('DELETE FROM installing WHERE request=?').run(id);
    db.query('DELETE FROM fences WHERE request=?').run(id);
  }).immediate(); }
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
      db.query('DELETE FROM fences WHERE request=?').run(id);
      db.query('DELETE FROM installing WHERE request=? AND installSha=?').run(id, sha);
      // A concurrent placement read may already have recovered this exact handoff.
      return !!fresh.changes || !!db.query('SELECT 1 FROM installs WHERE request=? AND started=0').get(id) || !!db.query('SELECT 1 FROM pending WHERE installSha=?').get(sha);
    }).immediate();
  } finally { db.close(); }
}

function held(db: Database, root: string) {
  const latest = db.query(`SELECT fact, installSha, installs.at FROM events JOIN installs USING (installSha)
    ORDER BY events.at DESC, events.rowid DESC LIMIT 1`).get() as { fact: string; installSha: string; at: string } | null;
  if (!latest) return !!db.query('SELECT 1 FROM installs').get();
  if (latest.fact === 'fleet-canary-open') return false;
  if (Date.now() - Date.parse(latest.at) < opsNumber('fleet-canary.yaml#bulk_open.hold_min', root) * 60_000) return true;
  const sha = latest.installSha;
  const watch = readRailWatch(root);
  if (watch.carded.some(k => k.startsWith(sha.slice(0,12) + ':')) || watch.rx?.some(r => r.sha === sha && r.status !== 'false-rollback')) return true;
  for (const [row] of db.query('SELECT row FROM results WHERE installSha=?').values(sha)) {
    const r = JSON.parse(String(row));
    if (!r.observed && canaryPolicy().regressions.has(r.reason)) return true;
  }
  db.query('INSERT OR IGNORE INTO decisions VALUES (?,?,?,?)').run(sha,'fleet-watch','Canary hold expired',new Date().toISOString());
  db.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(sha);
  return false;
}

// Keep the same SQLite writer lock as queueCanary until the synchronous dispatch returns.
export function launchIfOpen(root: string, launch: () => void, host = '', exempt = false) {
  const db = canaryLedger(root);
  try {
    return db.transaction(() => {
      if (host && db.query('SELECT 1 FROM fences WHERE host=? AND expires>?').get(hostKey(host), Date.now())) return false;
      if (!exempt && held(db, root)) return false;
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
    db = canaryLedger(root);
    // Recover a committed rail result even if the producer died before queueCanary.
    const active = db.query('SELECT request FROM installing').values();
    if (active.length) {
      const rows = readRailRows(root);
      for (const [request] of active) {
        const id = String(request);
        if (rows.some(r => r.id === id && r.phase === 'result')) {
          queueCanary(root, id);
          cancelRailFence(root, id);
        }
      }
    }
    const ledger = db;
    return db.transaction(() => {
      ledger.query('DELETE FROM fences WHERE expires<=?').run(Date.now());
      ledger.exec("DELETE FROM installing WHERE request NOT IN (SELECT request FROM fences WHERE host='')");
      return held(ledger, root);
    }).immediate();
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
