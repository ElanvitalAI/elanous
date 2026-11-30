/**
 * MSG-LEDGER-LOCK-CONTENTION (CEO 11-30 13:5x) — real SQLite files in a temp dir and real Bun child processes on the
 * same file. Expected values are literals (journal modes · row counts · retry observations), never product constants.
 * No real ledger is touched: every child runs with ELANOUS_STATE_DIR inside the temp dir.
 */
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { Database, constants } from 'bun:sqlite';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, openMsgStoreReadOnly, readUnreadCount } from './msg-store.js';
import { immediateWithLockRetry, type LedgerLockRetryObservation } from './ledger-lock.js';

// Real child processes under gate load (same headroom as msg-post-idempotent.test.ts).
setDefaultTimeout(60_000);

const dirs: string[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];
afterEach(() => {
  for (const child of children.splice(0)) { try { child.kill(); } catch { /* already gone */ } }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'msg-ledger-lock-'));
  dirs.push(dir);
  return dir;
}

const journalMode = (path: string): string => {
  const db = new Database(path, { readonly: true });
  try { return (db.query('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode; }
  finally { db.close(); }
};

/** A ledger the old way: written, then put in the rollback journal with no WAL side files left (never-WAL on disk). */
function legacyLedger(path: string, body: string): void {
  const first = new MsgStore(path);
  first.post({ from: 'SIM-OP', to: 'SIM-COS', body });
  first.close();
  const raw = new Database(path);
  expect((raw.query('PRAGMA journal_mode = DELETE').get() as { journal_mode: string }).journal_mode).toBe('delete');
  raw.close();
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
}

const STORE_MODULE = JSON.stringify(join(import.meta.dir, 'msg-store.js'));

/** A child that holds BEGIN IMMEDIATE on `path` for `holdMs`, writing `<dir>/held` once it has the lock. */
function spawnLockHolder(dir: string, path: string, holdMs: number) {
  const script = `
    import { Database } from 'bun:sqlite';
    import { writeFileSync } from 'node:fs';
    const db = new Database(${JSON.stringify(path)});
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('BEGIN IMMEDIATE');
    db.exec("INSERT INTO t(x) VALUES ('holder')");
    writeFileSync(${JSON.stringify(join(dir, 'held'))}, '');
    Bun.sleepSync(${holdMs});
    db.exec('COMMIT');
    db.close();
  `;
  const child = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, ELANOUS_STATE_DIR: dir }, stdout: 'pipe', stderr: 'pipe' });
  children.push(child);
  return child;
}

async function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await Bun.sleep(5);
  }
}

test('a new ledger file opens in WAL', () => {
  const path = join(tempDir(), 'messages.db');
  new MsgStore(path).close();
  expect(journalMode(path)).toBe('wal');
});

test('a rollback-journal ledger switches to WAL on the next writable open and keeps its rows', () => {
  const path = join(tempDir(), 'messages.db');
  legacyLedger(path, 'before the switch');
  expect(journalMode(path)).toBe('delete');
  const reopened = new MsgStore(path);
  try { expect(reopened.list('SIM-COS').map(m => m.body)).toEqual(['before the switch']); }
  finally { reopened.close(); }
  expect(journalMode(path)).toBe('wal');
});

test('a reader holding an open read transaction does not block a post (WAL snapshot)', () => {
  const path = join(tempDir(), 'messages.db');
  const store = new MsgStore(path, { busyTimeoutMs: 200 });
  store.post({ from: 'SIM-OP', to: 'SIM-COS', body: 'one' });
  const reader = new Database(path, { readonly: true });
  try {
    reader.exec('BEGIN');
    expect(reader.query("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'SIM-COS'").get()).toEqual({ n: 1 });
    // Rollback journal: this commit waited on the reader's SHARED lock until «database is locked».
    store.post({ from: 'SIM-OP', to: 'SIM-COS', body: 'two' });
    expect(reader.query("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'SIM-COS'").get()).toEqual({ n: 1 });
    reader.exec('COMMIT');
    expect(reader.query("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'SIM-COS'").get()).toEqual({ n: 2 });
  } finally { reader.close(); store.close(); }
});

test('a reader process mid-transaction: the open still works (old mode blocks the post), the next open converts, the old reader keeps reading', async () => {
  const dir = tempDir();
  const path = join(dir, 'messages.db');
  legacyLedger(path, 'seed');
  const reader = `
    import { Database } from 'bun:sqlite';
    import { existsSync, writeFileSync } from 'node:fs';
    const wait = (f) => { while (!existsSync(f)) Bun.sleepSync(5); };
    const r = new Database(${JSON.stringify(path)}, { readonly: true });
    r.exec('PRAGMA busy_timeout = 5000');
    r.exec('BEGIN'); r.query('SELECT COUNT(*) FROM msg_messages').get();
    writeFileSync(${JSON.stringify(join(dir, 'r1'))}, '');
    wait(${JSON.stringify(join(dir, 'go1'))}); r.exec('COMMIT');
    writeFileSync(${JSON.stringify(join(dir, 'r2'))}, '');
    wait(${JSON.stringify(join(dir, 'go2'))});
    r.exec('BEGIN');
    const row = r.query("SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = 'SIM-COS'").get();
    r.exec('COMMIT');
    console.log(JSON.stringify(row));
  `;
  const child = Bun.spawn([process.execPath, '-e', reader], { env: { ...process.env, ELANOUS_STATE_DIR: dir }, stdout: 'pipe', stderr: 'pipe' });
  children.push(child);
  await waitForFile(join(dir, 'r1'));
  const store = new MsgStore(path, { busyTimeoutMs: 100 });
  let error = '';
  try {
    expect(journalMode(path)).toBe('delete');
    // The rollback journal: a reader's SHARED lock holds off this commit — the live «database is locked».
    try { store.post({ from: 'SIM-OP', to: 'SIM-COS', body: 'blocked' }); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  } finally { store.close(); }
  expect(error).toBe('database is locked');
  writeFileSync(join(dir, 'go1'), '');
  await waitForFile(join(dir, 'r2'));
  const after = new MsgStore(path);
  try { after.post({ from: 'SIM-OP', to: 'SIM-COS', body: 'after the switch' }); } finally { after.close(); }
  expect(journalMode(path)).toBe('wal');
  writeFileSync(join(dir, 'go2'), '');
  expect([await child.exited, (await new Response(child.stdout as ReadableStream).text()).trim()]).toEqual([0, '{"n":2}']);
});

test('a read-only open recreates WAL side files a raw writer removed', () => {
  const dir = tempDir();
  const path = join(dir, 'messages.db');
  const store = new MsgStore(path);
  store.post({ from: 'SIM-OP', to: 'SIM-COS', body: 'kept' });
  store.close();
  // A raw writer without PERSIST_WAL closing last (an old binary · Linux default) deletes -wal/-shm.
  const raw = new Database(path);
  raw.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  raw.query('SELECT 1').get();
  raw.close();
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
  const ro = openMsgStoreReadOnly(path);
  try { expect(ro.list('SIM-COS').map(m => m.body)).toEqual(['kept']); } finally { ro.close(); }
  expect(readUnreadCount('SIM-COS', path)).toBe(1);
});

test('immediateWithLockRetry: a BEGIN locked by another process is retried, the body runs once', async () => {
  const dir = tempDir();
  const path = join(dir, 'ledger.db');
  const setup = new Database(path);
  setup.exec('PRAGMA journal_mode = WAL; CREATE TABLE t(x TEXT)');
  setup.close();
  const holder = spawnLockHolder(dir, path, 400);
  await waitForFile(join(dir, 'held'));
  const db = new Database(path);
  db.exec('PRAGMA busy_timeout = 100');
  const seen: LedgerLockRetryObservation[] = [];
  let bodyRuns = 0;
  try {
    const out = immediateWithLockRetry(db, 'test.write', () => { bodyRuns++; db.exec("INSERT INTO t(x) VALUES ('mine')"); return 'written'; },
      { retries: 20, baseMs: 20, random: () => 0.5, observe: o => seen.push(o) });
    expect(out).toBe('written');
  } finally { db.close(); }
  expect(await holder.exited).toBe(0);
  expect(bodyRuns).toBe(1);
  expect(seen.length).toBe(1);
  expect(seen[0]!.label).toBe('test.write');
  expect(seen[0]!.outcome).toBe('ok');
  expect(seen[0]!.retries).toBeGreaterThanOrEqual(1);
  const check = new Database(path, { readonly: true });
  try { expect(check.query('SELECT x FROM t ORDER BY rowid').all()).toEqual([{ x: 'holder' }, { x: 'mine' }]); } finally { check.close(); }
});

test('immediateWithLockRetry: a stuck writer gives up after the retry budget with one observation', async () => {
  const dir = tempDir();
  const path = join(dir, 'ledger.db');
  const setup = new Database(path);
  setup.exec('PRAGMA journal_mode = WAL; CREATE TABLE t(x TEXT)');
  setup.close();
  spawnLockHolder(dir, path, 5_000);
  await waitForFile(join(dir, 'held'));
  const db = new Database(path);
  db.exec('PRAGMA busy_timeout = 50');
  const seen: LedgerLockRetryObservation[] = [];
  let bodyRuns = 0;
  let error = '';
  try {
    immediateWithLockRetry(db, 'test.stuck', () => { bodyRuns++; }, { retries: 2, baseMs: 10, random: () => 0, observe: o => seen.push(o) });
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  finally { db.close(); }
  expect(error).toBe('database is locked');
  expect(bodyRuns).toBe(0);
  expect(seen).toEqual([{ label: 'test.stuck', retries: 2, outcome: 'gave-up' }]);
});

test('immediateWithLockRetry: a locked error thrown after the body started is not retried', () => {
  const db = new Database(':memory:');
  const seen: LedgerLockRetryObservation[] = [];
  let bodyRuns = 0;
  let error = '';
  try {
    immediateWithLockRetry(db, 'test.inside', () => { bodyRuns++; throw new Error('database is locked'); }, { observe: o => seen.push(o) });
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  finally { db.close(); }
  expect([error, bodyRuns, seen.length]).toEqual(['database is locked', 1, 0]);
});

// Scale model of the live failure: live readers scan a 310 MB file for seconds under load 40 against a 5 s busy wait;
// here each reader holds its snapshot for SCAN_MS across a queue read while writers wait at most WRITER_BUSY_MS.
// Rollback journal (origin/main): writers fail «database is locked» · WAL: zero.
const SCAN_MS = 300;
const WRITER_BUSY_MS = 250;

test('6 writer processes × 4 slow-scan reader processes on one ledger: zero locked errors, every post landed', async () => {
  const dir = tempDir();
  const path = join(dir, 'messages.db');
  new MsgStore(path).close();
  const done = join(dir, 'writers-done');
  const writer = (n: number) => `
    import { MsgStore } from ${STORE_MODULE};
    const store = new MsgStore(${JSON.stringify(path)}, { busyTimeoutMs: ${WRITER_BUSY_MS} });
    let locked = 0; let other = 0;
    for (let k = 0; k < 40; k++) {
      try {
        const m = store.post({ from: 'W${n}', to: k % 2 === 0 ? 'SIM-COS' : 'SIM-OP', body: 'w${n}-' + k });
        if (k % 4 === 0) store.recordReceipt({ messageId: m.id, recipient: m.to, state: 'delivered', source: 'tui-queue' });
      } catch (e) { if (/locked/.test(String(e))) locked++; else other++; }
    }
    store.close();
    console.log(JSON.stringify({ locked, other }));
  `;
  const reader = () => `
    import { existsSync } from 'node:fs';
    import { openMsgStoreReadOnly, readUnreadCount } from ${STORE_MODULE};
    const store = openMsgStoreReadOnly(${JSON.stringify(path)});
    let locked = 0; let other = 0; let reads = 0;
    const deadline = Date.now() + 45000;
    while (!existsSync(${JSON.stringify(done)}) && Date.now() < deadline) {
      for (const seat of ['SIM-COS', 'SIM-OP']) {
        try {
          store.db.exec('BEGIN');
          try { store.list(seat, 0, 100); Bun.sleepSync(${SCAN_MS}); store.unreadCount(seat); } finally { store.db.exec('COMMIT'); }
          readUnreadCount(seat, ${JSON.stringify(path)}); reads++;
        } catch (e) { if (/locked/.test(String(e))) locked++; else other++; }
      }
    }
    store.close();
    console.log(JSON.stringify({ locked, other, reads: reads > 0 }));
  `;
  const spawn = (script: string) => {
    const child = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, ELANOUS_STATE_DIR: dir }, stdout: 'pipe', stderr: 'pipe' });
    children.push(child);
    return child;
  };
  const readers = [0, 1, 2, 3].map(() => spawn(reader()));
  const writers = [0, 1, 2, 3, 4, 5].map(n => spawn(writer(n)));
  const out = async (child: ReturnType<typeof Bun.spawn>) => ({
    code: await child.exited,
    stdout: (await new Response(child.stdout as ReadableStream).text()).trim(),
    stderr: (await new Response(child.stderr as ReadableStream).text()).trim(),
  });
  const writerOut = await Promise.all(writers.map(out));
  await Bun.write(done, '');
  const readerOut = await Promise.all(readers.map(out));
  expect(writerOut.map(o => [o.code, o.stdout])).toEqual(Array.from({ length: 6 }, () => [0, '{"locked":0,"other":0}']));
  expect(readerOut.map(o => [o.code, o.stdout])).toEqual(Array.from({ length: 4 }, () => [0, '{"locked":0,"other":0,"reads":true}']));
  const check = new Database(path, { readonly: true });
  try {
    expect(check.query("SELECT recipient, COUNT(*) AS n FROM msg_messages WHERE sender LIKE 'W%' GROUP BY recipient ORDER BY recipient").all())
      .toEqual([{ recipient: 'SIM-COS', n: 120 }, { recipient: 'SIM-OP', n: 120 }]);
  } finally { check.close(); }
});
