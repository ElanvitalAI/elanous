import { CapsuleView } from './capsule-workspace-view.js';
import { Database } from 'bun:sqlite';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statfsSync, mkdtempSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { openPrescription, prescriptionFile, readPrescriptions } from '../kit/mail-door/cos-prescriptions.js';
import { logDiagnostic } from '../mss/logging/diagnostic-sink.js';
import { salvageCapsuleWorktree } from './fleet-child-harness-worktree.js';
import { mountPoints, mountedUnder, type MountPorts } from './capsule-mounts.js';
import { sweepWorkspaceGc, workspaceGcPolicy, type WorkspaceGcPort, type WorkspaceRow } from './capsule-workspace-gc.js';

type Root = { path: string; repo: string; kind: WorkspaceRow['kind'] };
type Row = WorkspaceRow & { pid?: number; repo?: string; baseSha?: string; upper?: string; lower?: string; head?: string; autopsyMarker?: string };
const alive = (pid?: number): boolean | null => {
  if (!pid) return null;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' ? false : null; }
};
const command = (cmd: string, args: readonly string[], env = process.env) => execFileSync(cmd, [...args], { encoding: 'utf8', env });
const git = (cwd: string, args: readonly string[]) => command('git', ['-C', cwd, ...args]);
export const workspaceSalvageId = (path: string) => createHash('sha256').update(path).digest('hex');
const bytes = (path: string): number => Number(command('du', ['-sk', '--', path]).split(/\s/)[0]) * 1024;
function checkUpper(path: string): void {
  const s = lstatSync(path);
  if (s.isDirectory()) for (const name of readdirSync(path)) checkUpper(join(path, name));
  else if (!s.isFile() && !s.isSymbolicLink()) throw Error('Upper has unsupported special files; retained');
}

/** Minimal durable pool port. The pool can supply its own port; this store owns legacy worktree registrations. */
export function openWorkspaceStore(stateRoot = elanousStateRoot(), mountPorts?: MountPorts) {
  const root = join(stateRoot, 'capsule-ws'); mkdirSync(root, { recursive: true });
  const db = new Database(join(root, 'ledger.sqlite'));
  // Parallel capsules and missions register at the same time; wait for the writer instead of failing with «database is locked».
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('CREATE TABLE IF NOT EXISTS roots(path TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS rows(path TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(path TEXT, kind TEXT, reason TEXT, at INTEGER);');
  const roots = (): Root[] => db.query('SELECT value FROM roots').all().map((r: any) => JSON.parse(r.value));
  const stored = (): Row[] => db.query('SELECT value FROM rows').all().map((r: any) => JSON.parse(r.value));
  const put = (row: WorkspaceRow) => { db.query('INSERT OR REPLACE INTO rows VALUES (?,?)').run(row.path, JSON.stringify(row)); };
  const identity = (path: string) => { const s = lstatSync(path); return `${s.dev}:${s.ino}`; };
  const scope = (path: string, expected?: string) => {
    if (expected && identity(path) !== expected) throw Error('Workspace identity changed');
    const r = roots().find(r => dirname(path) === r.path);
    if (!r || realpathSync(r.path) !== r.path || lstatSync(path).isSymbolicLink()) throw Error('Workspace escaped registered root');
    return r;
  };
  const event = (path: string, kind: string, reason: string) => { db.query('INSERT INTO events VALUES (?,?,?,?)').run(path, kind, reason, Date.now()); };
  const port: WorkspaceGcPort = {
    exclusive: fn => {
      // Registrations from parallel capsules are short; wait briefly for the pool lock before giving up.
      let unlock = tryAdvisoryFileLock(join(root, 'pool.lock'));
      for (let waited = 0; !unlock && waited < 5000; waited += 25) { Bun.sleepSync(25); unlock = tryAdvisoryFileLock(join(root, 'pool.lock')); }
      if (!unlock) throw Error('Workspace pool busy; retry next tick');
      try { return db.transaction(fn).immediate(); } finally { unlock(); }
    }, put,
    rows: () => stored().map(r => {
      const ownerAlive = r.pid ? alive(r.pid) : r.ownerAlive;
      if (ownerAlive === false && r.state === 'live') { r = { ...r, state: 'dead', changedAt: Date.now() }; put(r); }
      return { ...r, ownerAlive, bytes: lstatSync(r.path, { throwIfNoEntry: false }) ? bytes(r.path) : 0 };
    }),
    // A registered root can disappear with its repository (a removed checkout); skip it instead of failing the sweep.
    folders: () => roots().filter(r => lstatSync(r.path, { throwIfNoEntry: false })).flatMap(r => {
      if (realpathSync(r.path) !== r.path) throw Error('Workspace root changed');
      return readdirSync(r.path).flatMap(name => {
        const path = join(r.path, name), s = lstatSync(path);
        return s.isDirectory() ? [{ path, mtime: s.mtimeMs, bytes: bytes(path), kind: r.kind, identity: identity(path) }] : [];
      });
    }),
    freeBytes: () => Math.min(...[root, ...roots().filter(r => lstatSync(r.path, { throwIfNoEntry: false })).map(r => r.path)].map(path => { const s = statfsSync(path); return s.bavail * s.bsize; })),
    unmount: mount => { command('umount', ['--', mount]); },
    salvage: row => {
      if (!lstatSync(row.path, { throwIfNoEntry: false })) return;
      const r = scope(row.path, row.identity), meta = row as Row;
      if (!meta.upper && lstatSync(join(row.path, 'upper'), { throwIfNoEntry: false })?.isDirectory()
          && !lstatSync(join(row.path, '.git'), { throwIfNoEntry: false })) { meta.upper = join(row.path, 'upper'); put(meta); }

      const dir = join(root, 'salvage', workspaceSalvageId(row.path)); mkdirSync(dir, { recursive: true });
      if (meta.upper && meta.lower && meta.baseSha) {
        const commit = meta.head ?? new CapsuleView(meta.lower, meta.upper).commit(r.repo, meta.baseSha, 'Salvage capsule overlay');
        git(r.repo, ['update-ref', `refs/heads/capsule-salvage/${workspaceSalvageId(row.path)}`, commit]);
        meta.head = commit; put(meta); // A retry after unmount must not reinterpret the empty mountpoint as deletions.
        return;
      }
      if (meta.upper) {
        if (row.kind === 'autopsy' && resolve(meta.upper) === row.path) throw Error('Only autopsy upper remains; retained');
        if (realpathSync(meta.upper) !== resolve(meta.upper)) throw Error('Upper path changed');
        checkUpper(meta.upper);
        // Save the raw upper as a plumbing tree, including whiteout names. No checkout or lower copy required.
        const scratch = mkdtempSync(join(tmpdir(), 'capsule-salvage-'));
        try {
          const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index'), GIT_WORK_TREE: meta.upper };
          const g = (args: string[]) => command('git', ['-C', r.repo, ...args], env);
          g(['read-tree', '--empty']); g(['add', '-f', '-A']);
          const tree = g(['write-tree']).trim(); const commit = g(['commit-tree', tree, '-m', 'Capsule upper salvage']).trim();
          g(['update-ref', 'refs/salvage/' + workspaceSalvageId(row.path), commit]);
          if (row.kind === 'autopsy' && resolve(meta.upper).startsWith(row.path + '/')) {
            const kept = join(dir, 'upper'); renameSync(meta.upper, kept); meta.upper = kept; put(meta);
          }
        } finally { rmSync(scratch, { recursive: true, force: true }); }
      } else {
        if (realpathSync(git(row.path, ['rev-parse', '--show-toplevel']).trim()) !== realpathSync(row.path)) throw Error('Unrecognized workspace; retained');
        // An orphan has no launch SHA: retain its entire reachable history, then use the existing diff format.
        if (!meta.baseSha) git(row.path, ['bundle', 'create', join(dir, 'commits.bundle'), 'HEAD']);
        salvageCapsuleWorktree({ worktree: row.path, salvageDir: dir, baseSha: meta.baseSha ?? git(row.path, ['rev-parse', 'HEAD']).trim() }, git);
      }
    },
    remove: row => {
      if (lstatSync(row.path, { throwIfNoEntry: false })) {
        const r = scope(row.path, row.identity);
        // Unknown mounts must never be traversed, even if a predecessor omitted its mount row.
        // An unreadable mount list also throws here, so the folder is retained.
        if (mountedUnder(row.path, mountPoints(mountPorts))) throw Error('Unrecorded or busy mount; retained');
        if ((row as Row).upper) rmSync(row.path, { recursive: true });
        else git(r.repo, ['worktree', 'remove', '--force', row.path]);
      }
      const marker = (row as Row).autopsyMarker;
      if (marker && lstatSync(marker, { throwIfNoEntry: false })) renameSync(marker, join(dirname(marker), 'autopsy-swept.json'));
      db.query('DELETE FROM rows WHERE path=?').run(row.path);
    },
    refusal: (path, reason) => event(path, 'refusal', reason),
    prescription: reason => {
      const file = prescriptionFile(stateRoot), id = 'capsule-workspace-disk-red';
      if (!readPrescriptions(file).some(r => r.id === id)) openPrescription(file,
        { id, owner: 'GUARDIAN', deputy: 'OP', dueAt: new Date().toISOString(), verify: reason }, new Date());
    },
    observe: summary => logDiagnostic('capsule-workspace', 'gc-tick', summary),
  };
  return { port, close: () => db.close(), register(path: string, repo: string, kind: WorkspaceRow['kind'], baseSha?: string) {
    port.exclusive(() => {
      const parent = realpathSync(dirname(path));
      db.query('INSERT OR REPLACE INTO roots VALUES (?,?)').run(parent, JSON.stringify({ path: parent, repo: resolve(repo), kind }));
      put({ path: join(parent, path.split('/').pop()!), repo, baseSha, kind, state: 'live', changedAt: Date.now(), pid: process.pid,
        ownerAlive: true, identity: identity(path), bytes: 0, upperBytes: 0, mounts: [] } as Row);
    });
  } };
}
export function registerWorkspace(path: string, repo: string, kind: WorkspaceRow['kind'], baseSha?: string, stateRoot?: string) {
  const s = openWorkspaceStore(stateRoot); try { s.register(path, repo, kind, baseSha); } finally { s.close(); }
}
export function finishWorkspace(path: string, kept: boolean, ttlMs: number, stateRoot: string, at: number, marker: string) {
  const s = openWorkspaceStore(stateRoot);
  try { s.port.exclusive(() => {
    const row = s.port.rows().find(r => r.path === path);
    if (row) s.port.put({ ...row, pid: undefined, ownerAlive: false, state: kept ? 'dead' : 'harvested',
      kind: kept ? 'autopsy' : row.kind, changedAt: at, expiresAt: at + ttlMs, autopsyMarker: kept ? marker : undefined } as Row);
  }); } finally { s.close(); }
}
export function workspaceCommand(action: string, stateRoot?: string) {
  const s = openWorkspaceStore(stateRoot);
  try { return action === 'ls' ? s.port.exclusive(() => s.port.rows()) : sweepWorkspaceGc(s.port, workspaceGcPolicy(stateRoot), Date.now()); }
  finally { s.close(); }
}
