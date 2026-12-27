import { canaryPolicy } from '../kit/pr-steward/fleet-canary.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { readRailWatch } from '../land-graph/rail-watch.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { hqInstalled, readRailRows } from '../kit/stage-ledger/rail.js';
import { Database } from 'bun:sqlite';
import { debug } from '../debug/log.js';

const file = (root: string) => join(root, 'fleet-canary.sqlite');
export function canaryLedger(root: string) {
  const db = new Database(file(root), { create: true });
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS subagent_canaries (request TEXT PRIMARY KEY, row TEXT);
    CREATE TABLE IF NOT EXISTS installing (request TEXT PRIMARY KEY, installSha TEXT);
    CREATE TABLE IF NOT EXISTS launching (id TEXT PRIMARY KEY, until INTEGER);
    CREATE TABLE IF NOT EXISTS probes (request TEXT PRIMARY KEY, row TEXT);
    CREATE TABLE IF NOT EXISTS fences (request TEXT, host TEXT, expires INTEGER, PRIMARY KEY(request,host));
    CREATE TABLE IF NOT EXISTS installs (installSha TEXT PRIMARY KEY, at TEXT, fact TEXT, request TEXT UNIQUE, started INTEGER);
    CREATE TABLE IF NOT EXISTS events (request TEXT PRIMARY KEY, installSha TEXT, at TEXT);
    CREATE TABLE IF NOT EXISTS pending (installSha TEXT, issue TEXT, row TEXT, PRIMARY KEY(installSha, issue));
    CREATE TABLE IF NOT EXISTS results (installSha TEXT, goal TEXT, row TEXT, PRIMARY KEY(installSha, goal));
    CREATE TABLE IF NOT EXISTS told (installSha TEXT, what TEXT, PRIMARY KEY(installSha, what));
    CREATE TABLE IF NOT EXISTS decisions (installSha TEXT PRIMARY KEY, by TEXT, reason TEXT, at TEXT)`);
  return db;
}

/** FLEET-LAUNCH-NO-WRITE-LOCK: a dispatch runs SSH for up to a minute. It used to keep this database's only write lock that long, so every other
 *  writer failed with «database is locked» after 5 s; on 12-22 two rail installs did. A dispatch now leaves a row here, and only a writer
 *  that must come after it waits. A crashed dispatch stops counting at `until`, one minute past the longest dispatch. */
function afterLaunches<T>(db: Database, waitSec: number, write: () => T): T {
  const deadline = Date.now() + waitSec * 1000 + 5000;
  for (;;) {
    const done = db.transaction(() => {
      const busy = db.query('SELECT 1 FROM launching WHERE until>?').get(Date.now());
      return busy && Date.now() < deadline ? null : { value: write() };
    }).immediate();
    if (done) return done.value;
    Bun.sleepSync(100);
  }
}

// The request marker supports interrupted handoff. Host markers only steer canary probes, never work placement.
export function fenceRailInstall(root: string, id: string, sha: string, timeoutSec: number) {
  const db = canaryLedger(root);
  try {
    afterLaunches(db, timeoutSec, () => {
      db.query('INSERT INTO installing VALUES (?, ?)').run(id, sha);
      fence(db, root, id, '');
    });
  } finally { db.close(); }
}

export const hostKey = (host: string) => host.toLowerCase().split('.')[0]!;
function fence(db: Database, root: string, id: string, host: string) {
  const until = Date.now() + (host
    ? opsNumber('fleet-canary.yaml#bulk_open.host_fence_sec', root) * 1000
    : opsNumber('fleet-canary.yaml#bulk_open.fence_min', root) * 60_000);
  db.query('INSERT OR REPLACE INTO fences VALUES (?,?,?)').run(id, hostKey(host), until);
}
export function hostFence(root: string, id: string, host: string, active: boolean) {
  const db = canaryLedger(root);
  try {
    if (active) fence(db, root, id, host);
    else db.query('DELETE FROM fences WHERE request=? AND host=?').run(id, hostKey(host));
  } finally { db.close(); }
}
/** RAIL-HOST-MARKER-NOT-VERDICT: a fleet launch holds this ledger's write lock while it runs over SSH, longer than the 5 s a marker
 *  waits. On 12-22 the marker of one host could not be written, and a host that had the new build was recorded «database is locked». The
 *  marker only steers probes, so a marker that cannot be written is logged and never decides the install; one left behind expires. */
export async function installingHost<T>(root: string, id: string, host: string, install: () => Promise<T>) {
  const mark = (active: boolean) => {
    try { hostFence(root, id, host, active); }
    catch (e) { debug.log('worker.fleet-canary', 'host-marker-unwritten', { request: id, host, active, error: String(e) }); }
  };
  mark(true);
  try { return await install(); } finally { mark(false); }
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
  return queueCanaryWrite(root, id, launchTimeoutSec);
}

export function acceptSubagentCanary<T>(root: string, id: string, accept: (db: Database, sha: string) => T): T | undefined {
  return queueCanaryWrite(root, id, 0, accept) as T | undefined;
}

function queueCanaryWrite<T>(root: string, id: string, launchTimeoutSec: number, accept?: (db: Database, sha: string) => T) {
  const result = readRailRows(root).find(r => r.id === id && r.phase === 'result');
  const sha = result?.meta?.target;
  if (!result || !hqInstalled({ outcome: result.outcome === 'done' ? 'ok' : 'failed', rc: result.meta?.rc }) || typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) return accept ? undefined : false;
  const db = canaryLedger(root);
  try {
    return afterLaunches(db, launchTimeoutSec, () => {
      const fresh = db.query("INSERT OR IGNORE INTO installs VALUES (?, ?, 'fleet-canary-pending', ?, 0)").run(sha, result.at, id);
      db.query('INSERT OR IGNORE INTO events VALUES (?, ?, ?)').run(id, sha, result.at);
      db.query('DELETE FROM fences WHERE request=?').run(id);
      db.query('DELETE FROM installing WHERE request=? AND installSha=?').run(id, sha);
      if (accept) return accept(db, sha);
      // A concurrent placement read may already have recovered this exact handoff.
      return !!fresh.changes || !!db.query('SELECT 1 FROM installs WHERE request=? AND started=0').get(id) || !!db.query('SELECT 1 FROM pending WHERE installSha=?').get(sha);
    });
  } finally { db.close(); }
}

function held(db: Database, root: string, landing = false) {
  const latest = db.query(`SELECT fact, installSha, installs.at, events.request FROM events JOIN installs USING (installSha)
    ORDER BY events.at DESC, events.rowid DESC LIMIT 1`).get() as { fact: string; installSha: string; at: string; request: string } | null;
  if (!latest) return !!db.query('SELECT 1 FROM installs').get();
  // Running owners always block. A failed install is superseded only by a later
  // verified 3/3 canary, never by a timeout, manual open, or an older success.
  const capsules = landing ? [] : db.query(`SELECT subagent_canaries.row FROM subagent_canaries JOIN events USING (request)
    ORDER BY events.at DESC, events.rowid DESC`).values();
  let newerOpen = false;
  for (const [value] of capsules) {
    const row = JSON.parse(String(value));
    if (row.state === 'running' || (row.state !== 'open' && !newerOpen)) return true;
    if (row.state === 'open') newerOpen = true;
  }
  // Old joined fleet-bulk-hold rows are also rail evidence. Keep the landing
  // decision and its audit independent of the placement of ordinary work.
  if (!landing || latest.fact === 'fleet-canary-open') return false;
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

/** RAIL-WAITS-FOR-GREEN-CANARY: what the mandatory canary says about one installed build. `none` = this ledger never saw the install.
 *  A hold that only ran out of time (`fleet-watch`) lets work go on, but it is not a green canary, and neither is
 *  one that somebody opened: only the canary's own passing results are. */
export function installedCanary(root: string, sha: string, now = Date.now()): 'none' | 'green' | 'running' | 'not-green' {
  if (!existsSync(file(root))) return 'none';
  const db = canaryLedger(root);
  try {
    const row = db.query('SELECT fact, at, started FROM installs WHERE installSha=?').get(sha) as { fact: string; at: string; started: number } | null;
    if (!row) return 'none';
    const gating = db.query('SELECT row FROM results WHERE installSha=?').values(sha).map(([r]) => JSON.parse(String(r)) as { observed?: boolean; reason: string }).filter(r => !r.observed);
    if (gating.length) return gating.filter(r => r.reason === canaryPolicy().pass.reason).length >= canaryPolicy().required ? 'green' : 'not-green';
    if (row.started > now || (row.started === 0 && now - Date.parse(row.at) < opsNumber('fleet-canary.yaml#bulk_open.hold_min', root) * 60_000)) return 'running';
    return 'not-green';
  } finally { db.close(); }
}

/** Why the mandatory canary of one build is not green. `environment` = every failed probe names a known reason outside the build (no host, a
 *  time limit, GitHub). No result, or a reason nobody listed, is unknown: it says nothing in the build's favour. */
export function canaryReason(root: string, sha: string): { why: string; cause: 'regression' | 'environment' | 'unknown' } {
  const db = canaryLedger(root);
  try {
    const p = canaryPolicy();
    const failed = db.query('SELECT row FROM results WHERE installSha=?').values(sha).map(([r]) => JSON.parse(String(r)) as { observed?: boolean; reason: string; host?: string }).filter(r => !r.observed && r.reason !== p.pass.reason);
    return { why: failed.map(r => r.reason + (r.host ? ' on ' + r.host : '')).join(', ') || 'no result',
      cause: failed.some(r => p.regressions.has(r.reason)) ? 'regression' : failed.length && failed.every(r => p.environment.has(r.reason)) ? 'environment' : 'unknown' };
  } finally { db.close(); }
}

// Decide and register the dispatch in one short transaction. An install recorded after it waits for the dispatch to return (afterLaunches).
export function launchIfOpen(root: string, launch: () => void, _host = '', exempt = false,
  dispatchSec = opsNumber('fleet-canary.yaml#bulk_open.fence_min', root) * 60) {
  const db = canaryLedger(root), id = crypto.randomUUID();
  try {
    const open = db.transaction(() => {
      if (!exempt && held(db, root)) return false;
      db.query('DELETE FROM launching WHERE until<=?').run(Date.now());
      db.query('INSERT INTO launching VALUES (?,?)').run(id, Date.now() + (dispatchSec + 60) * 1000);
      return true;
    }).immediate();
    if (!open) return false;
    try { launch(); } finally { db.query('DELETE FROM launching WHERE id=?').run(id); }
    return true;
  } finally { db.close(); }
}

// Order by installation, not harvest. An unfinished run cannot clear a previous hold.
export function bulkHeld(root: string, landing = false) {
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
      return held(ledger, root, landing);
    }).immediate();
  } catch { return true; } finally { db?.close(); }
}

export async function launchCanary(stateRoot: string, ...args: string[]) {
  const { spawnElanous } = await import('../instance/spawn-elanous.js');
  const child = spawnElanous(['rail', ...(args.length > 1 ? args : ['canary', ...args])], { stateDir: stateRoot, detached: true, stdio: 'ignore' });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
