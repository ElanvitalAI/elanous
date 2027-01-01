// DAMAGED-WORKER-LIST-STARTS-ANEW: a damaged worker list is put aside and starts empty, by itself.
// S: every batch of a server writes the worker list first. C: on 12-30 the file of two servers was damaged when els stopped, and for five hours no
//    work could start there. Q: how does a server get out of that alone? A: the list holds only what runs now and can be written again, so it is
//    copied into `broken-worker-registry-<time>/` and emptied IN PLACE, through SQLite and its locks.
// ⛔ Never move or delete the file instead: a program that still has it open removes `-wal` by NAME when it stops, and that is then the log of the new
//    list — the same damage once more. A process also loses its locks when it opens and closes the file beside SQLite, so all of this is a child process.
// ⛔ Only for this list. A database with a person's data is never emptied by a program: any other file name is refused.
// 세 얼굴: 관측 = one stderr line ⊕ `nexus.worker-registry damaged-set-aside` / 판단 근거 = the code of SQLite ⊕ its own check, read again under the lock /
//   수복과 인계 = the copy stays (the newest three), and what cannot be emptied keeps the old error with the reason.
import { constants, type Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';

export const WORKER_LIST = 'worker-registry.sqlite';
const ASIDE = 'broken-worker-registry-', KEEP = 3; // not-policy: copies of a list that can be written again
const WAIT_MS = 60_000; // not-policy: longer than the emptying of the largest list; a lock older than this belongs to a process that died
const PARTS = ['', '-wal', '-shm'];

export const isDamaged = (error: unknown): boolean => /^SQLITE_(CORRUPT|NOTADB)/.test(String((error as { code?: unknown } | null)?.code ?? ''));
/** A worker of another process writes again within this time (a residence beats, a body reports each tool). Until then «not in the list» says nothing. */
const SETTLE_MS = 15 * 60_000; // not-policy: longer than the slowest beat; the guard in spot-retire-guard.ts reads the same table
export const isSettling = (anew: string | null, nowMs: number): boolean => anew !== null && nowMs - Date.parse(anew) < SETTLE_MS;

/** Which log file belongs to the list now. While a connection has its log open the number is not given to another file. */
export function logIdentity(path: string): string {
  if (path === ':memory:' || process.platform === 'win32') return ''; // Windows does not remove a file that is open
  try { const s = statSync(`${path}-wal`); return `${s.dev}:${s.ino}`; } catch { return 'none'; }
}

/** The last program that closes the list leaves its log file there. Removing it by name is what cut off a connection that had lost its locks. */
export function keepLog(db: Database): void {
  try { db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1); } catch { /* an older SQLite: the log is removed, logIdentity sees it */ }
}

/** Between «emptied» and «its tables are there» another process finds no table for a moment. */
const TABLES = ['workers', 'worker_hosts', 'worker_watch', 'worker_watch_archive', 'worker_watch_history', 'worker_watch_active_ranges', 'worker_watch_finished_ranges',
  'worker_registration_counts', 'worker_stop_requests', 'worker_list_anew'];
export const lostItsTables = (error: unknown): boolean => TABLES.includes(/no such table: (?:main\.)?(\w+)/.exec(String((error as Error | null)?.message ?? ''))?.[1] ?? '');

/** Empties the damaged list at `path`. Throws `cause` when that is not possible. */
export function mendWorkerList(path: string, cause: unknown): void {
  const no = (why: string): never => {
    process.stderr.write(`worker list is damaged and stays as it is (${why}): ${path}\n`);
    throw cause;
  };
  if (basename(path) !== WORKER_LIST) no('not the worker list');
  const r = spawnSync(process.execPath, [import.meta.path, path], { encoding: 'utf8', timeout: 2 * WAIT_MS, env: { ...process.env, BUN_BE_BUN: '1' } }); // wait-reason: another process may be mending first
  const said = r.stdout?.trim().split('\n').at(-1) ?? '';
  if (r.status !== 0) no(r.error?.message ?? (r.stderr?.trim().split('\n').find(l => /error/i.test(l)) || `exit ${r.status}`));
  if (said === 'whole') return; // another process was first
  if (said === 'person') {
    if (firstTold(path)) process.stderr.write(`worker list is damaged: ${path}. Here a person decides; nothing was changed\n`);
    throw cause;
  }
  process.stderr.write(`worker list was damaged: put aside in ${said}, a new one is in use\n`);
  debug.log('nexus.worker-registry', 'damaged-set-aside', { path, aside: said, cause: String(cause) });
}

/** Said once a day, not by each of the many short programs that read the list. */
function firstTold(path: string): boolean {
  const mark = `${path}.damage-told`;
  try { if (Date.now() - statSync(mark).mtimeMs < 86_400_000) return false; } catch { /* not told yet */ }
  try { writeFileSync(mark, new Date().toISOString()); } catch { /* told again next time */ }
  return true;
}

type AskHq = (env: Readonly<Record<string, string | undefined>>) => boolean;
/** Only a Linux server that is no headquarters repairs its list by itself. On a Mac and on Windows a person decides. ELANOUS_HOST_ROLE can only say that
 *  this is a headquarters, never that it is none: the list of headquarters is asked without it as well. */
export async function repairsItself(platform: NodeJS.Platform = process.platform, env: Readonly<Record<string, string | undefined>> = process.env, asked?: AskHq): Promise<boolean> {
  if (platform !== 'linux') return false;
  const onHq = asked ?? (await import('../../kit/heavy-offload/live.js')).onHq;
  try { if (onHq(env) || onHq({})) return false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return true;
}

async function whole(path: string): Promise<boolean> {
  const { Database } = await import('bun:sqlite');
  let db: InstanceType<typeof Database> | undefined;
  try {
    db = new Database(path);
    db.exec('PRAGMA busy_timeout = 5000'); // wait-reason: another program is writing
    return (db.query('PRAGMA quick_check(1)').get() as { quick_check?: string }).quick_check === 'ok';
  } catch (error) {
    if (isDamaged(error)) return false;
    throw error;
  } finally { db?.close(); }
}

/** The emptying itself. In the product only the child process below comes here, after `repairsItself`. */
export async function empty(path: string): Promise<string> {
  const aside = mkdtempSync(join(dirname(path), `${ASIDE}${new Date().toISOString().replace(/\D/g, '')}-`));
  for (const p of PARTS) if (existsSync(path + p)) copyFileSync(path + p, join(aside, WORKER_LIST + p));
  const { DatabaseSync } = await import('node:sqlite') as unknown as { DatabaseSync: new (path: string, o: object) => { exec(sql: string): void; enableDefensive?(on: boolean): void; close(): void } };
  const wipe = (): void => {
    const db = new DatabaseSync(path, { defensive: false });
    try {
      db.enableDefensive?.(false);
      db.exec('PRAGMA busy_timeout = 5000; PRAGMA writable_schema = ON; DELETE FROM sqlite_schema; PRAGMA writable_schema = RESET; VACUUM;' // wait-reason: another program is writing
        + ' CREATE TABLE IF NOT EXISTS worker_list_anew (at TEXT NOT NULL);');
      db.exec(`INSERT INTO worker_list_anew VALUES ('${new Date().toISOString()}')`);
    } finally { db.close(); }
  };
  try { wipe(); } catch (error) {
    // SQLITE_CORRUPT and SQLITE_NOTADB. Anything else (busy, disk full) says nothing about the first page, and that page may be in use by others.
    if (![11, 26].includes((Number((error as { errcode?: unknown }).errcode) || 0) & 0xff)) throw error;
    // Its first page is no database any more, so nobody can read it: that page is written anew, still in the same file.
    const { Database } = await import('bun:sqlite'), blank = new Database(':memory:');
    blank.exec('CREATE TABLE t (a); DROP TABLE t');
    const page = Buffer.from(blank.serialize()).subarray(0, 4096), f = openSync(path, 'r+');
    blank.close();
    page[18] = page[19] = 2; // the header's word for «has a write-ahead log»
    try { writeSync(f, page, 0, page.length, 0); } finally { closeSync(f); }
    wipe();
  }
  if (!await whole(path)) throw new Error('still damaged after it was emptied');
  const copies = readdirSync(dirname(path)).filter(f => f.startsWith(ASIDE)).map(f => join(dirname(path), f)).map(f => ({ f, at: statSync(f).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const old of copies.slice(KEEP)) if (old.f !== aside) rmSync(old.f, { recursive: true, force: true });
  return aside;
}

async function child(path: string): Promise<void> {
  const lock = `${path}.mending`, end = Date.now() + WAIT_MS;
  if (basename(path) !== WORKER_LIST) throw new Error('not the worker list');
  for (;;) {
    try { mkdirSync(lock); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > end) throw error;
      try { if (Date.now() - statSync(lock).mtimeMs > WAIT_MS) rmSync(lock, { recursive: true, force: true }); } catch { /* it ended just now */ }
      await Bun.sleep(100); // wait-reason: another process holds the lock and is mending
    }
  }
  try { console.log(await whole(path) ? 'whole' : await repairsItself() ? await empty(path) : 'person'); } finally { rmSync(lock, { recursive: true, force: true }); }
}

// No top-level await: a file that is loaded with `require` may not have one, and the release build refuses it.
if (import.meta.main && process.argv[2]) child(process.argv[2]).catch((error: unknown) => { console.error(error); process.exitCode = 1; });
