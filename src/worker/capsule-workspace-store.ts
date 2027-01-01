import { COMMIT_UNKNOWN, KEPT_COPY, markFolderCommitOutcome, recordFolderCommitBeforeRemove, removedFoldersLedgerPath } from '../kit/reap/removed-commit-ledger.js';
import { CapsuleView } from './capsule-workspace-view.js';
import { Database } from 'bun:sqlite';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statfsSync, mkdtempSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { isOperatingHouse } from '../instance/resolve.js';
import { seenPath } from '../kit/reap/seen-path.js';
import { ignoredWork } from '../kit/reap/worktree-reclaim.js';
import { saveFleetHeadAtHq } from '../kit/reap/fleet-hq-save.js';
import { endedFleetHeads } from '../kit/reap/fleet-capsule.js';
import { holdsRepository } from '../kit/reap/mission-worktrees.js';
import { hostPath, hostPathAbsolute } from './host-layout.js';
import { spotShortOfRoom } from '../kit/resource-facts/spot-room.js';
import { openPrescription, prescriptionFile, readPrescriptions } from '../kit/mail-door/cos-prescriptions.js';
import { logDiagnostic } from '../mss/logging/diagnostic-sink.js';
import { salvageCapsuleWorktree } from './fleet-child-harness-worktree.js';
import { mountPoints, mountedUnder, type MountPorts } from './capsule-mounts.js';
import { RUN_STATE_ENV, withoutRunState } from './ended-run-state.js';
import { isLeftoverCopy, LEFTOVER_ENV, leftoverRoots, lendToFleet, type LeftoverPorts } from './leftover-copies.js';
import { FAILED_STAYS, SPOT_AUTOPSY_ENV, endedRunFiles, sweepWorkspaceGc, workspaceGcPolicy, type GcPolicy, type WorkspaceGcPort, type WorkspaceInspection, type WorkspaceRow } from './capsule-workspace-gc.js';

type Root = { path: string; repo: string; kind: WorkspaceRow['kind'] };
type Row = WorkspaceRow & { pid?: number; repo?: string; baseSha?: string; upper?: string; lower?: string; head?: string; autopsyMarker?: string; /** the commit that holds the whole copy of a failed body (failed-copy.ts) */ wholeCopy?: string };
const alive = (pid?: number): boolean | null => {
  if (!pid) return null;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' ? false : null; }
};
// The difference of a failed body can be many megabytes. At Node's 1 MB its copy was refused at every sweep and never went (12-31).
const ANSWER_MAX = 1 << 28; // not-policy: the same limit as left-work.ts
const command = (cmd: string, args: readonly string[], env = process.env) => execFileSync(cmd, [...args], { encoding: 'utf8', env, maxBuffer: ANSWER_MAX });
const git = (cwd: string, args: readonly string[]) => command('git', ['-C', cwd, ...args]);
export const workspaceSalvageId = (path: string) => createHash('sha256').update(path).digest('hex');
const bytes = (path: string): number => Number(command('du', ['-sk', '--', path]).split(/\s/)[0]) * 1024;
const gitProbe = (cwd: string, args: readonly string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
function canonicalPath(path: string): string {
  try { return realpathSync(path); } catch { try { return join(realpathSync(dirname(path)), basename(resolve(path))); } catch { return resolve(path); } }
}
export function gitCommonRepo(dir: string): string | null {
  const r = gitProbe(dir, ['rev-parse', '--git-common-dir']);
  if (r.status !== 0 || !r.stdout.trim()) return null;
  const common = canonicalPath(resolve(dir, r.stdout.trim()));
  return basename(common) === '.git' ? dirname(common) : common;
}
/** Last real activity of a git worktree: last reflog entry timestamp and real working-tree files, never rewritten index/reflog mtimes. */
export function workspaceActivityMs(dir: string): number {
  let latest = 0;
  const gd = gitProbe(dir, ['rev-parse', '--git-dir']);
  if (gd.status === 0 && gd.stdout.trim()) {
    const reflogPath = join(resolve(dir, gd.stdout.trim()), 'logs', 'HEAD');
    const last = existsSync(reflogPath) ? (readFileSync(reflogPath, 'utf8').trim().split('\n').filter(Boolean).at(-1)?.split('\t')[0] ?? '') : '';
    const m = />\s+(\d+)\s+[+-]\d{4}$/.exec(last.trim());
    if (m) latest = Math.max(latest, Number(m[1]) * 1000);
    if (!latest) { const ct = gitProbe(dir, ['show', '-s', '--format=%ct', 'HEAD']); const s = Number(ct.stdout.trim()); if (ct.status === 0 && s > 0) latest = s * 1000; }
  }
  const walk = (cur: string, depth: number) => {
    if (depth > 8) return;
    try {
      for (const e of readdirSync(cur, { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules' || e.isSymbolicLink()) continue;
        const p = join(cur, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.isFile()) { try { const m = lstatSync(p).mtimeMs; if (m > latest) latest = m; } catch { /* raced */ } }
      }
    } catch { /* raced */ }
  };
  walk(dir, 0);
  if (!latest) try { latest = lstatSync(dir).mtimeMs; } catch { /* gone */ }
  return latest;
}
function activeMounts(): string[] {
  if (process.platform === 'linux') return readFileSync('/proc/self/mountinfo', 'utf8').split('\n')
    .map(l => l.split(' ')[4]?.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))).filter((m): m is string => !!m);
  if (process.platform === 'darwin') return command('mount', []).split('\n').flatMap(l => { const m = / on (.+) \([^)]*\)$/.exec(l); return m?.[1] ? [m[1]] : []; });
  throw Error('Mount inspection unsupported on platform; retained');
}
function activeProcessCwds(): Set<string> | null {
  const out = new Set<string>();
  if (process.platform === 'linux') {
    try {
      for (const n of readdirSync('/proc')) if (/^\d+$/.test(n) && Number(n) !== process.pid) { try { out.add(canonicalPath(readlinkSync(`/proc/${n}/cwd`))); } catch { /* exited */ } }
      return out;
    } catch { return null; }
  }
  if (process.platform === 'darwin') {
    const r = spawnSync('lsof', ['-a', '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5000 });
    if (r.error || !r.stdout) return null;
    let pid = 0;
    for (const l of r.stdout.split('\n')) { if (l.startsWith('p')) pid = Number(l.slice(1)); else if (l.startsWith('n') && pid && pid !== process.pid) out.add(seenPath(l.slice(1))); }
    return out;
  }
  return null;
}
function checkUpper(path: string): void {
  const s = lstatSync(path);
  if (s.isDirectory()) for (const name of readdirSync(path)) checkUpper(join(path, name));
  else if (!s.isFile() && !s.isSymbolicLink()) throw Error('Upper has unsupported special files; retained');
}

/** HQ said it holds this commit. Only read: a preview asks too, and it writes nothing (no store yet = HQ said nothing yet). */
export function heldAnswer(stateRoot: string, commit: string): boolean {
  const file = join(stateRoot, 'capsule-ws', 'ledger.sqlite');
  if (!existsSync(file)) return false;
  const db = new Database(file, { readonly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000'); // not-policy: as in the store itself
    return !!db.query("SELECT 1 FROM sqlite_master WHERE name='held'").get() && !!db.query('SELECT 1 FROM held WHERE id=?').get(commit);
  } finally { db.close(); }
}

/** Minimal durable pool port. The pool can supply its own port; this store owns legacy worktree registrations. */
export function openWorkspaceStore(stateRoot = elanousStateRoot(), mountPorts?: MountPorts) {
  const root = join(stateRoot, 'capsule-ws'); mkdirSync(root, { recursive: true });
  const db = new Database(join(root, 'ledger.sqlite'));
  // Parallel capsules and missions register at the same time; wait for the writer instead of failing with «database is locked».
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('CREATE TABLE IF NOT EXISTS roots(path TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS rows(path TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(path TEXT, kind TEXT, reason TEXT, at INTEGER); CREATE TABLE IF NOT EXISTS held(id TEXT PRIMARY KEY);');
  const roots = (): Root[] => db.query('SELECT value FROM roots').all().map((r: any) => JSON.parse(r.value));
  const stored = (): Row[] => db.query('SELECT value FROM rows').all().map((r: any) => JSON.parse(r.value));
  const put = (row: WorkspaceRow) => { db.query('INSERT OR REPLACE INTO rows VALUES (?,?)').run(row.path, JSON.stringify(row)); };
  const holds = (id: string): boolean => !!db.query('SELECT 1 FROM held WHERE id=?').get(id);
  const identity = (path: string) => { const s = lstatSync(path); return `${s.dev}:${s.ino}`; };
  /** The commit a folder leaves behind, and who has it. The saved commit comes first: an unmounted overlay is an empty folder. Git is asked only in a folder with its own `.git`, or it would answer for the one around it. */
  const commitOf = (row: Row): { commit: string; where: string } => {
    const own = () => lstatSync(join(row.path, '.git'), { throwIfNoEntry: false }) ? gitProbe(row.path, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim() : '';
    const copy = `${KEPT_COPY}${join(root, 'salvage', workspaceSalvageId(row.path))}`;
    const commit = row.kind === 'mission-workdir' ? own() : row.head || row.wholeCopy || own() || row.baseSha || '';
    return commit ? { commit, where: holds(commit) ? `hq:${commit}` : row.kind === 'mission-workdir' ? 'origin' : copy } : { commit: row.kind === 'mission-workdir' ? '' : COMMIT_UNKNOWN, where: copy };
  };
  const scope = (path: string, expected?: string) => {
    if (expected && identity(path) !== expected) throw Error('Workspace identity changed');
    const r = roots().find(r => dirname(path) === r.path || (r.kind === 'mission-workdir' && dirname(dirname(path)) === r.path
      && !lstatSync(dirname(path)).isSymbolicLink() && realpathSync(dirname(path)) === dirname(path)));
    if (!r || realpathSync(r.path) !== r.path || lstatSync(path).isSymbolicLink()) throw Error('Workspace escaped registered root');
    return r;
  };
  const event = (path: string, kind: string, reason: string) => { db.query('INSERT INTO events VALUES (?,?,?,?)').run(path, kind, reason, Date.now()); };
  let cwdCache: Set<string> | null | undefined;
  const runLocked = <T>(waitMs: number, fn: () => T): { ran: true; value: T } | { ran: false } => {
    let unlock = tryAdvisoryFileLock(join(root, 'pool.lock'));
    for (let waited = 0; !unlock && waited < waitMs; waited += 25) { Bun.sleepSync(25); unlock = tryAdvisoryFileLock(join(root, 'pool.lock')); }
    if (!unlock) return { ran: false };
    cwdCache = undefined;
    try { return { ran: true, value: fn() }; } finally { cwdCache = undefined; unlock(); }
  };
  const port: WorkspaceGcPort = {
    exclusive: fn => {
      const r = runLocked(5000, fn);
      if (!r.ran) throw Error('Workspace pool busy; retry next tick');
      return r.value;
    },
    tryExclusive: fn => runLocked(0, fn),
    registerRoot: (rootPath, kind, repo = '') => {
      port.exclusive(() => {
        const st = lstatSync(rootPath, { throwIfNoEntry: false });
        if (!st?.isDirectory() && !st?.isSymbolicLink()) return;
        const real = realpathSync(rootPath);
        if (!lstatSync(real, { throwIfNoEntry: false })?.isDirectory()) return;
        db.query('INSERT OR IGNORE INTO roots VALUES (?,?)').run(real, JSON.stringify({ path: real, repo: repo ? canonicalPath(repo) : '', kind }));
      });
    },
    inspectMissionWorkdir: (row): WorkspaceInspection => {
      if (!lstatSync(row.path, { throwIfNoEntry: false })) return { inUse: false, clean: true, pushed: true, activityAt: 0, ignored: [] }; // nothing is left to keep: its row goes too
      if (cwdCache === undefined) cwdCache = activeProcessCwds();
      if (cwdCache === null) return { inUse: true, clean: false, pushed: false, activityAt: row.changedAt, reason: 'process-check-failed' };
      const prefix = row.path + '/';
      for (const cwd of cwdCache) if (cwd === row.path || cwd.startsWith(prefix)) return { inUse: true, clean: false, pushed: false, activityAt: row.changedAt };
      const inside = gitProbe(row.path, ['rev-parse', '--is-inside-work-tree']);
      if (inside.status !== 0 || inside.stdout.trim() !== 'true') return { inUse: false, clean: false, pushed: false, activityAt: row.changedAt, reason: 'not-git-worktree' };
      const st = gitProbe(row.path, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching', '-z']);
      if (st.status !== 0) return { inUse: false, clean: false, pushed: false, activityAt: row.changedAt, reason: 'git-check-failed' };
      // a half-finished removal leaves tracked files missing: that is ours, not somebody's edit
      const seen = st.stdout.split('\0').filter(l => l && !(row.tombstone && l.startsWith(' D '))), ignored = seen.filter(l => l.startsWith('!! ')).map(l => l.slice(3));
      if (ignored.length !== seen.length) return { inUse: false, clean: false, pushed: false, activityAt: row.changedAt };
      const remotes = gitProbe(row.path, ['for-each-ref', '--count=1', 'refs/remotes']);
      if (remotes.status !== 0) return { inUse: false, clean: true, pushed: false, activityAt: row.changedAt, reason: 'git-check-failed' };
      if (!remotes.stdout.trim()) return { inUse: false, clean: true, pushed: false, activityAt: workspaceActivityMs(row.path), ignored };
      // A linked worktree shares its branches and stash with its repository and loses only HEAD. A full copy (`.git` is not a pointer file) holds the only
      // copy of every branch, tag and stash in it; worktrees made from it cannot be judged from here, so it stays.
      const full = !lstatSync(join(row.path, '.git'), { throwIfNoEntry: false })?.isFile();
      if (full && lstatSync(join(row.path, '.git', 'worktrees'), { throwIfNoEntry: false })) return { inUse: false, clean: true, pushed: false, activityAt: row.changedAt, reason: 'has-worktrees' };
      const unpushed = gitProbe(row.path, ['rev-list', '--count', 'HEAD', ...(full ? ['--all'] : []), '--not', '--remotes']);
      if (unpushed.status !== 0 || !/^\d+$/u.test(unpushed.stdout.trim())) return { inUse: false, clean: true, pushed: false, activityAt: row.changedAt, reason: 'git-check-failed' };
      // HQ said that it holds this very commit (kept-at-hq.ts). A full copy may hold more than its HEAD, so there it does not count.
      if (Number(unpushed.stdout.trim()) !== 0 && (full || !holds(gitProbe(row.path, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim()))) return { inUse: false, clean: true, pushed: false, activityAt: workspaceActivityMs(row.path), ignored };
      return { inUse: false, clean: true, pushed: true, activityAt: workspaceActivityMs(row.path), ignored };
    },
    saveMissionWorkdirAtHq: row => {
      const before = port.inspectMissionWorkdir!(row);
      if (before.inUse || !before.clean || before.reason || before.pushed) return before;
      // A full copy may contain other unsaved branches, tags or stashes, so saving only HEAD is insufficient.
      if (!lstatSync(join(row.path, '.git'), { throwIfNoEntry: false })?.isFile()) return before;
      const status = gitProbe(row.path, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching', '-z']);
      if (status.status !== 0 || status.stdout.split('\0').some(line => line && !line.startsWith('!! '))) return { ...before, reason: 'git-check-failed' };
      for (const name of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
        const state = gitProbe(row.path, ['rev-parse', '--git-path', name]);
        if (state.status !== 0 || !state.stdout.trim()) return { ...before, reason: 'git-check-failed' };
        if (lstatSync(resolve(row.path, state.stdout.trim()), { throwIfNoEntry: false })) return { ...before, reason: 'fleet-merge-unfinished' };
      }
      const flags = gitProbe(row.path, ['ls-files', '-v', '-z']);
      if (flags.status !== 0 || flags.stdout.split('\0').some(line => /^[a-z] /u.test(line) || line.startsWith('S '))) return { ...before, reason: 'fleet-hidden-index' };
      const nested = holdsRepository(row.path, (args, cwd) => { const r = gitProbe(cwd, args); return { status: r.status ?? -1, stdout: r.stdout ?? '' }; });
      if (nested !== false) return { ...before, reason: nested ? 'nested-repository' : 'git-check-failed' };
      const head = gitProbe(row.path, ['rev-parse', '--verify', 'HEAD^{commit}']);
      const sha = head.stdout.trim();
      if (head.status !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)) return { ...before, reason: 'git-check-failed' };
      const saved = saveFleetHeadAtHq(row.path, sha);
      if (!saved.ok) return { ...before, reason: saved.why };
      const after = port.inspectMissionWorkdir!(row);
      const again = gitProbe(row.path, ['rev-parse', '--verify', 'HEAD^{commit}']);
      if (again.status !== 0 || again.stdout.trim() !== sha) return { ...after, pushed: false, reason: 'hq-head-changed' };
      return { ...after, pushed: after.clean && !after.inUse && !after.reason };
    }, put,
    rows: () => stored().map(r => {
      const ownerAlive = r.pid ? alive(r.pid) : r.ownerAlive;
      if (ownerAlive === false && r.state === 'live') { r = { ...r, state: 'dead', changedAt: Date.now() }; put(r); }
      return { ...r, ownerAlive, bytes: lstatSync(r.path, { throwIfNoEntry: false }) ? bytes(r.path) : 0 };
    }),
    row: path => { const r = db.query('SELECT value FROM rows WHERE path=?').get(path) as { value: string } | null; return r ? JSON.parse(r.value) as Row : undefined; },
    // A registered root can disappear with its repository (a removed checkout); skip it instead of failing the sweep.
    folders: () => {
      const existing = new Set(stored().map(r => r.path));
      const hasGit = (p: string) => !!lstatSync(join(p, '.git'), { throwIfNoEntry: false });
      return roots().filter(r => lstatSync(r.path, { throwIfNoEntry: false })).flatMap(r => {
        if (realpathSync(r.path) !== r.path) throw Error('Workspace root changed');
        return readdirSync(r.path).flatMap(name => {
          const path = join(r.path, name), s = lstatSync(path);
          if (!s.isDirectory()) return [];
          if (r.kind !== 'mission-workdir') return [{ path, mtime: s.mtimeMs, bytes: bytes(path), kind: r.kind as WorkspaceRow['kind'], identity: identity(path) }];
          if (hasGit(path)) return [{ path, mtime: existing.has(path) ? s.mtimeMs : workspaceActivityMs(path), bytes: bytes(path), kind: 'mission-workdir', identity: identity(path) }];
          return readdirSync(path).flatMap(sub => {
            const sp = join(path, sub), ss = lstatSync(sp);
            return ss.isDirectory() && hasGit(sp) ? [{ path: sp, mtime: existing.has(sp) ? ss.mtimeMs : workspaceActivityMs(sp), bytes: bytes(sp), kind: 'mission-workdir', identity: identity(sp) }] : [];
          });
        });
      });
    },
    freeBytes: () => Math.min(...[root, ...roots().filter(r => lstatSync(r.path, { throwIfNoEntry: false })).map(r => r.path)].map(path => { const s = statfsSync(path); return s.bavail * s.bsize; })),
    unmount: mount => { command('umount', ['--', mount]); },
    salvage: row => {
      if (!lstatSync(row.path, { throwIfNoEntry: false })) return;
      const r = scope(row.path, row.identity), meta = row as Row;
      if (!meta.upper && lstatSync(join(row.path, 'upper'), { throwIfNoEntry: false })?.isDirectory()
          && !lstatSync(join(row.path, '.git'), { throwIfNoEntry: false })) { meta.upper = join(row.path, 'upper'); put(meta); }

      const dir = join(root, 'salvage', workspaceSalvageId(row.path)); mkdirSync(dir, { recursive: true });
      if (meta.upper && meta.lower && meta.baseSha) {
        const commit = meta.head ?? new CapsuleView(meta.lower, meta.upper).commitWithPatch(r.repo, meta.baseSha, 'Salvage capsule overlay', undefined, true).commit;
        if (!commit) return;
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
        // Ignored work is not included in the worktree diff; keep the checkout rather than lose it. A link, a build and our own debug logs are no work: every
        // capsule has a linked `node_modules` and a `log/`, so before 12-29 not one kept copy ever went, not even at a full disk (44 GB on two spots).
        const work = ignoredWork(row.path, git(row.path, ['status', '--porcelain', '--ignored=matching', '-z']));
        if (!work || work.length) throw Error(`Ignored files in workspace; retained: ${work?.join(', ') ?? 'unreadable'}`);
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
        const meta = row as Row;
        // REMOVED-FOLDER-LEAVES-ITS-COMMIT: folder and commit are written down first, so that HQ can be asked afterwards for each one by itself. No line, no removal.
        const ledger = removedFoldersLedgerPath(stateRoot), kept = commitOf(meta);
        const written = recordFolderCommitBeforeRemove(ledger, { folder: row.path, ...kept, by: 'capsule-workspace', at: new Date().toISOString() });
        if (!written.ok) throw Error(`Removal not recorded (${written.why}); retained`);
        try {
          if (meta.upper) rmSync(row.path, { recursive: true });
          else if (row.kind === 'mission-workdir') {
            const repo = meta.repo || r.repo || gitCommonRepo(row.path) || '';
            const linked = repo && repo !== row.path && lstatSync(join(row.path, '.git'), { throwIfNoEntry: false })?.isFile();
            if (linked) {
              try { git(repo, ['worktree', 'remove', '--force', row.path]); }
              catch (e) { if (!row.tombstone) throw e; rmSync(row.path, { recursive: true, force: true }); try { git(repo, ['worktree', 'prune']); } catch { /* pruned next tick */ } }
            } else {
              rmSync(row.path, { recursive: true, force: true });
              if (repo && repo !== row.path && existsSync(repo)) try { git(repo, ['worktree', 'prune']); } catch { /* pruned next tick */ }
            }
          } else git(r.repo, ['worktree', 'remove', '--force', row.path]);
        } catch (e) { markFolderCommitOutcome(ledger, { folder: row.path, commit: kept.commit, ok: false, error: String(e).split('\n')[0]! }); throw e; }
        markFolderCommitOutcome(ledger, { folder: row.path, commit: kept.commit, ok: true });
      }
      const marker = (row as Row).autopsyMarker;
      if (marker && lstatSync(marker, { throwIfNoEntry: false })) renameSync(marker, join(dirname(marker), 'autopsy-swept.json'));
      db.transaction(() => { event(row.path, 'removed', 'Workspace removed by cleanup'); db.query('DELETE FROM rows WHERE path=?').run(row.path); })();
    },
    refusal: (path, reason) => event(path, 'refusal', reason),
    prescription: reason => {
      const file = prescriptionFile(stateRoot), id = 'capsule-workspace-disk-red';
      if (!readPrescriptions(file).some(r => r.id === id)) openPrescription(file,
        { id, owner: 'GUARDIAN', deputy: 'OP', dueAt: new Date().toISOString(), verify: reason }, new Date());
    },
    observe: summary => logDiagnostic('capsule-workspace', 'gc-tick', summary),
  };
  return { port,
    /** The commits that keep a finished folder here. Read without the pool's lock and without measuring a folder. */
    unsaved: (): string[] => [...new Set(stored().flatMap(r => {
      if (r.kind === 'autopsy') return r.wholeCopy && !holds(r.wholeCopy) ? [r.wholeCopy] : [];
      if (r.keepReason !== 'unpushed-commits' || r.state === 'live' || r.ownerAlive !== false || !lstatSync(join(r.path, '.git'), { throwIfNoEntry: false })?.isFile()) return [];
      const id = gitProbe(r.path, ['rev-parse', '--verify', 'HEAD^{commit}']).stdout.trim();
      return /^[0-9a-f]{40}$/u.test(id) && !holds(id) ? [id] : [];
    }))],
    /** The work copies outside a body's own folder whose commit HQ was not seen to hold. */
    leftovers: (): string[] => stored().filter(r => r.keepReason === 'unpushed-commits' && isLeftoverCopy(r.path)).map(r => r.path),
    /** The copies of failed bodies, the oldest first. Nothing is measured. */
    failed: (): Row[] => stored().filter(r => r.kind === 'autopsy' && r.state !== 'live' && r.ownerAlive === false).sort((a, b) => a.changedAt - b.changedAt),
    holds, /** HQ has answered this server at least once */ answered: (): boolean => !!db.query('SELECT 1 FROM held LIMIT 1').get(), wholeCopyIs: (path: string, commit: string | undefined) => { const row = port.row!(path); if (row) put({ ...row, wholeCopy: commit } as Row); },
    /** Every copy of a failed body that stays longer than a day, with the reason. */
    stays: () => stored().flatMap(r => { const why = r.kind === 'autopsy' ? r.keepReason?.split(FAILED_STAYS).at(-1) : undefined; return why && why !== 'failed-copy-to-look-at' ? [{ folder: basename(r.path), why }] : []; }),
    hold: (ids: readonly string[]): number => {
      if (ids.some(id => !/^[0-9a-f]{40}$/u.test(id))) throw Error('Not a commit id');
      for (const id of ids) db.query('INSERT OR IGNORE INTO held VALUES (?)').run(id);
      return ids.filter(holds).length;
    }, roots: () => port.exclusive(() => roots()), close: () => db.close(), register(path: string, repo: string, kind: WorkspaceRow['kind'], baseSha?: string, opts?: { pid?: number; owner?: string }) {
    port.exclusive(() => {
      const real = canonicalPath(path), parent = realpathSync(dirname(real));
      const resolvedRepo = repo ? canonicalPath(repo) : (gitCommonRepo(real) ?? '');
      db.transaction(() => {
        db.query('INSERT OR REPLACE INTO roots VALUES (?,?)').run(parent, JSON.stringify({ path: parent, repo: resolvedRepo, kind }));
        put({ path: real, repo: resolvedRepo, baseSha, kind, state: 'live', changedAt: Date.now(), pid: opts?.pid ?? process.pid,
          owner: opts?.owner, ownerAlive: true, identity: identity(real), bytes: 0, upperBytes: 0, mounts: [] } as Row);
      }).immediate();
    });
  } };
}
export function registerWorkspace(path: string, repo: string, kind: WorkspaceRow['kind'], baseSha?: string, stateRoot?: string, opts?: { pid?: number; owner?: string }) {
  const s = openWorkspaceStore(stateRoot); try { s.register(path, repo, kind, baseSha, opts); } finally { s.close(); }
}
export function finishWorkspace(path: string, kept: boolean, ttlMs: number, stateRoot: string, at: number, marker: string) {
  const s = openWorkspaceStore(stateRoot);
  try { s.port.exclusive(() => {
    const real = canonicalPath(path);
    const row = s.port.row!(real);
    if (row) s.port.put({ ...row, pid: undefined, ownerAlive: false, state: kept ? 'dead' : 'harvested',
      kind: kept ? 'autopsy' : row.kind, changedAt: at, expiresAt: at + ttlMs, autopsyMarker: kept ? marker : undefined } as Row);
  }); } finally { s.close(); }
}
export function finishMissionWorkspace(path: string, stateRoot?: string, at = Date.now()) {
  const s = openWorkspaceStore(stateRoot);
  try { s.port.exclusive(() => {
    const real = canonicalPath(path);
    const row = s.port.row!(real);
    if (row) s.port.put({ ...row, pid: undefined, ownerAlive: false, state: 'dead', changedAt: at, expiresAt: undefined } as Row);
  }); } finally { s.close(); }
}
export function workspaceCommand(action: string, stateRoot?: string, opts?: { roots?: readonly string[]; fleet?: string; ids?: readonly string[]; failed?: GcPolicy['failed']; platform?: NodeJS.Platform; leftovers?: LeftoverPorts; fleetRepo?: string }) {
  const s = openWorkspaceStore(stateRoot);
  try {
    if (action === 'unsaved') {
      // The fleet's own folder belongs to the operating house: a test never reads it.
      const at = opts?.fleet ?? (isOperatingHouse(stateRoot ?? elanousStateRoot()) ? hostPathAbsolute(hostPath('work', { owner: 'fleet' })) : null);
      const fleet = at ? endedFleetHeads(at, (tree, args) => gitProbe(tree, args).stdout) : [];
      // What the clean-up of hand, mission and source folders found that HQ was not yet seen to hold (its last pass wrote it down).
      const { handWtAgeReceiptPath, readHandWtAgeReceipt } = require('../kit/reap/hand-wt-age.js') as typeof import('../kit/reap/hand-wt-age.js');
      const folders = readHandWtAgeReceipt(handWtAgeReceiptPath(stateRoot ?? elanousStateRoot()))?.hqLacks ?? [];
      return { schema: 'unsaved-work/1', commits: [...new Set([...s.unsaved(), ...[...fleet, ...folders].filter(id => !s.holds(id))])], stays: s.stays() };
    }
    if (action === 'held') return { schema: 'held-work/1', held: s.hold(opts?.ids ?? []) };
    if (action === 'ls') return s.port.exclusive(() => s.port.rows());
    for (const r of opts?.roots ?? []) s.port.registerRoot?.(r, 'mission-workdir');
    const linux = (opts?.platform ?? process.platform) === 'linux', told = linux && process.env[LEFTOVER_ENV] === '1';
    if (told) for (const r of leftoverRoots(stateRoot ?? elanousStateRoot(), opts?.leftovers)) s.port.registerRoot?.(r, 'mission-workdir');
    const swept = sweepWorkspaceGc(s.port, { ...workspaceGcPolicy(stateRoot), shortAutopsy: Number(process.env[SPOT_AUTOPSY_ENV]) || undefined, short: copy => spotShortOfRoom(copy), failed: opts?.failed ?? (s.answered() ? { at: new Map() } : undefined), // a door that did not look: where HQ answers, no failed copy goes unasked
      ...(linux && process.env[RUN_STATE_ENV] === '1' ? { runState: (row: WorkspaceRow, ignored: readonly string[]) => withoutRunState(row.path, row.owner, ignored, endedRunFiles()) } : {}) }, Date.now());
    if (told) lendToFleet(s.leftovers(), opts?.fleetRepo ?? hostPathAbsolute(hostPath('repo')));
    return swept;
  } finally { s.close(); }
}
