// OLD-TEST-FOLDERS-GO: the folders finished tests leave in /tmp and /var/tmp, removed on one host.
// 12-23: nine servers held 38,000 of them. Nothing went back for them: a test that is cut off never runs its own clean-up.
// A folder goes only when its name is one our tests make, it is ours, nothing inside changed for `idle_hours`, no process names it (all of them read),
// and it holds no repository tied to GitHub, no worktree of another repository, no login or key file and no other disk.
// CHECK-FOLDER-GOES-WHEN-DONE: a landing check that is cut off leaves a whole checkout. It wrote the commits it was given beside it (`commits`):
// a checkout that stands on one of them with no file changed or added holds nothing of its own. Any other checkout stays.
// Whatever cannot be read is kept. 세 얼굴: 관측 = the receipt · 판단 근거 = macrophage-hygiene.yaml `test_folders` · 수복 = the pass.
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { spawnSync } from 'node:child_process';
import { readMacProcesses } from './test-folder-processes-mac.js';
export { readMacProcesses } from './test-folder-processes-mac.js';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { parse } from 'yaml';
import { DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH } from './hygiene.js';
import { openDeletionList, type DeletionList } from './listed-first.js';
import { checkCommitDurable } from './check-durability.js';

export interface TestFolderPolicy { roots: string[]; name_prefixes: string[]; idle_hours: number; max_seconds: number; batch: number }
export interface TestFolderReceipt { schema: 'test-folders-receipt/1'; at: string; endedAt: string; apply: boolean; seen: number; removed: number; removedBytes: number;
  freeBytesBefore: number; freeBytesAfter: number; kept: Record<string, number>; folders: string[]; /** listed now, removed by a later pass (LISTED-BEFORE-DELETED) */ waiting?: number; stopped?: string; refused?: string; cursor?: string }
export interface TestFolderDeps { now: () => number; uid: number;
  /** everything the live processes say: command lines, environments, open files. Throws when it cannot be read. */ inUse: () => string; freeBytes: (path: string) => number;
  /** A positive external observation; false or an error means retain. */ durable?: (sha: string) => boolean }

const RUN = 'simkit', RUN_NAME = /^simkit-\d{14}-\d+$/u, RUN_RECEIPT = 'simkit-receipt.json';
const PLAIN = /^[\w.-]+$/u;
export const LOGIN = /^(?:auth\.json|\.credentials\.json|\.git-credentials|\.netrc|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key))$/iu;
const HOUR = 3_600_000; // not-policy: an hour in ms

export function loadTestFolderPolicy(path = DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH): TestFolderPolicy {
  const p = (parse(readFileSync(path, 'utf8')) as { test_folders?: TestFolderPolicy }).test_folders;
  const texts = (v: unknown, ok: RegExp) => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && ok.test(x));
  if (!p || !texts(p.roots, /^\/[\w./-]+$/u) || !texts(p.name_prefixes, /^[\w.-]{3,}-$/u) || ![p.idle_hours, p.max_seconds, p.batch].every(n => Number.isFinite(n) && n > 0)) {
    throw Error('macrophage-hygiene.yaml test_folders: roots, name_prefixes (3 letters or more, ending in -), idle_hours, max_seconds and batch are needed');
  }
  return p;
}

// Every process with its command line, environment, folder and open files. `UNREAD` names one that is alive and does not show them; an ended
// one (Z) holds nothing, and a kernel thread (no maps) has no environment. $1 = the pass itself, whose own command line and files would answer for every folder it looks at.
const PROCESSES = `[ -d /proc/self ] || exit 3
for p in /proc/[0-9]*; do
  [ "$p" = "/proc/$1" ] && continue
  readlink "$p/cwd" && ls -l "$p/fd" && cat "$p/cmdline" "$p/maps" && { ! grep -q . "$p/maps" || cat "$p/environ"; } && { readlink "$p/root" "$p/exe"; echo; continue; }
  s=$(sed -n 's/^State:[[:space:]]*\\(.\\).*/\\1/p' "$p/status")
  [ -z "$s" ] || [ "$s" = Z ] || [ "$s" = X ] || echo "UNREAD $p"
done 2>/dev/null`;
export type ReadProcesses = (asRoot: boolean) => { status: number | null; stdout: string };
const readHere: ReadProcesses = asRoot => {
  if (process.platform === 'darwin') return readMacProcesses(asRoot);
  const sh = ['sh', '-c', PROCESSES, 'sh', String(process.pid)];
  const r = spawnSync(asRoot ? 'sudo' : sh[0]!, asRoot ? ['-n', ...sh] : sh.slice(1), { encoding: 'utf8', timeout: 60_000, maxBuffer: 256 * 2 ** 20 }); // not-policy: a bound on one read
  return { status: r.status, stdout: r.stdout ?? '' };
};
/** Another user's process shows its folder and files to root only, so what we may not read is asked again as root. One process that still
 *  does not answer could hold any folder: this throws and the pass removes nothing. */
export function processText(read: ReadProcesses = readHere): string {
  const blind = (r: { status: number | null; stdout: string }) => r.status !== 0 ? `exit ${r.status}` : /^UNREAD (\S+)$/mu.exec(r.stdout)?.[1] ?? null;
  let r = read(false);
  if (blind(r)) r = read(true);
  const why = blind(r);
  if (why) throw Error(`not every process could be read (${why})`);
  return r.stdout;
}
export const liveTestFolderDeps: TestFolderDeps = { now: Date.now, uid: process.getuid?.() ?? -1, inUse: processText,
  freeBytes: p => { const s = statfsSync(p); return Number(s.bavail) * Number(s.bsize); } };

const CHECK = 'elanous-gate-remote-', CHECKOUT = 't';
/** The checkout of a finished landing check: null = not such a folder. `why` = it holds something of its own. `tracked` = its login-like files that are in the commit. */
function checkCheckout(dir: string, durable: (sha: string) => boolean): { why: string | null; tracked: Set<string> } | null {
  const tree = join(dir, CHECKOUT);
  if (!basename(dir).startsWith(CHECK) || !existsSync(tree)) return null;
  let objectDir: string | undefined, alternate: string | undefined;
  const git = (...args: string[]) => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV, HOME: dir, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: dir };
    if (objectDir && alternate) { env.GIT_OBJECT_DIRECTORY = objectDir; env.GIT_ALTERNATE_OBJECT_DIRECTORIES = alternate; }
    if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
    const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', tree, ...args], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 2 ** 20, env }); // not-policy: a bound on one read
    if (r.status !== 0) throw Error('the checkout could not be read');
    return r.stdout;
  };
  const tracked = new Set<string>(), given = existsSync(join(dir, 'commits')) ? readFileSync(join(dir, 'commits'), 'utf8').split('\n').filter(Boolean) : [];
  const head = git('rev-parse', 'HEAD').trim();
  if (!/^[0-9a-f]{40}$/u.test(head)) return { why: 'commit could not be read', tracked };
  // Only ignored dependency-install trees are disposable; tracked changes and all other ignored files remain protected.
  const status = git('status', '--porcelain', '-z', '--untracked-files=all', '--ignored');
  if (status.split('\0').some(row => row && !(row.startsWith('!! ') && /(?:^|\/)node_modules\//u.test(row.slice(3))))) return { why: 'changed or added files', tracked };
  const safe = (sha: string) => { try { return durable(sha) === true; } catch { return false; } };
  if (!given.includes(head) || !safe(head)) {
    const parents = git('rev-list', '--parents', '-n', '1', head).trim().split(' ');
    // A check-created merge must have exactly the two inputs supplied to this check.
    if (given.includes(head) || parents.length !== 3 || parents[0] !== head || !parents.slice(1).every(p => given.includes(p) && /^[0-9a-f]{40}$/u.test(p) && safe(p))) {
      return { why: 'commit durability not verified', tracked };
    }
    // Verify that the checkout's merge tree has no additional changes beyond the merge itself.
    let merge: string, expected: string;
    try {
      expected = git('rev-parse', `${head}^{tree}`).trim();
      alternate = realpathSync(join(tree, git('rev-parse', '--git-path', 'objects').trim()));
      objectDir = mkdtempSync(join(tmpdir(), 'elanous-merge-verify-'));
      merge = git('merge-tree', '--write-tree', parents[1]!, parents[2]!).trim();
    } catch { return { why: 'merge cannot be verified', tracked }; }
    finally { if (objectDir) { try { rmSync(objectDir, { recursive: true, force: true }); } catch { /* the folder remains for ordinary tmp cleanup */ } } objectDir = undefined; }
    if (merge !== expected) return { why: 'merge contains additional changes', tracked };
  }
  for (const f of git('ls-files', '-z').split('\0')) if (LOGIN.test(basename(f))) tracked.add(join(tree, f));
  return { why: null, tracked };
}

/** Why a folder stays, or null. Reads all of it; a part that cannot be read throws. */
function look(dir: string, now: number, idleMs: number, durable: (sha: string) => boolean): { why: string | null; bytes: number } {
  const top = lstatSync(dir), base = realpathSync(dir), todo = [dir];
  let bytes = 0, newest = top.mtimeMs;
  if (now - newest < idleMs) return { why: 'used lately', bytes };
  const check = checkCheckout(dir, durable === checkCommitDurable ? sha => checkCommitDurable(sha, { tree: join(dir, CHECKOUT) }) : durable);
  if (basename(dir).startsWith(CHECK) && !check) return { why: 'checkout or commit missing', bytes };
  if (check?.why) return { why: check.why, bytes };
  while (todo.length) {
    const d = todo.pop()!, installed = d.includes('/node_modules'), names = readdirSync(d);
    for (const n of names) {
      const p = join(d, n), s = lstatSync(p);
      if (s.dev !== top.dev) return { why: 'another disk inside', bytes };
      bytes += s.blocks * 512; // not-policy: st_blocks unit
      newest = Math.max(newest, s.mtimeMs);
      if (s.isDirectory()) { todo.push(p); continue; }
      if (!s.isFile()) continue;
      if (!installed && s.size > 0 && LOGIN.test(n) && !check?.tracked.has(p)) return { why: 'login or key file', bytes };
      if (!installed && n === '.git') {
        const target = readFileSync(p, 'utf8').replace(/^gitdir:/u, '').trim(), at = target.startsWith('/') ? target : join(d, target);
        if (!existsSync(at) || !realpathSync(at).startsWith(`${base}/`)) return { why: 'worktree of another repository', bytes };
      }
      if (n === 'config' && (names.includes('HEAD') || basename(d) === '.git') && /github\.com/iu.test(readFileSync(p, 'utf8'))) return { why: 'repository with a GitHub remote', bytes };
    }
    if (now - newest < idleMs) return { why: 'used lately', bytes };
  }
  return { why: null, bytes };
}

/** Installed packages come read-only: folders inside are opened first. Links are removed, never followed. */
function removeAll(path: string): void {
  const open = (d: string) => { chmodSync(d, 0o700); for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) open(join(d, e.name)); };
  if (lstatSync(path).isDirectory()) open(path);
  rmSync(path, { recursive: true });
}

export function runTestFolders(o: { apply: boolean; policy: TestFolderPolicy; list?: DeletionList; stateRoot: string; cursor?: string }, deps: TestFolderDeps = liveTestFolderDeps): TestFolderReceipt {
  if (!o.stateRoot) throw Error('stateRoot is required');
  const p = o.policy, start = deps.now(), roots = p.roots.filter(r => existsSync(r) && !lstatSync(r).isSymbolicLink()).sort();
  const free = () => roots.length ? deps.freeBytes(roots[0]!) : 0;
  const r: TestFolderReceipt = { schema: 'test-folders-receipt/1', at: new Date(start).toISOString(), endedAt: '', apply: o.apply, seen: 0, removed: 0, removedBytes: 0,
    freeBytesBefore: free(), freeBytesAfter: 0, kept: {}, folders: [] };
  const keep = (why: string) => { r.kept[why] = (r.kept[why] ?? 0) + 1; };
  const end = () => { r.freeBytesAfter = free(); r.endedAt = new Date(deps.now()).toISOString(); return r; };
  type Row = { name: string; age: number };
  type Cursor = { phase: 'scan' | 'work'; after: string; rows: Row[]; last: string };
  const plain = (name: string) => PLAIN.test(name) && name !== '.' && name !== '..';
  let state: Cursor = { phase: 'scan', after: '', rows: [], last: '' };
  if (o.apply && o.cursor) {
    try {
      const saved = JSON.parse(o.cursor) as Cursor;
      if ((saved.phase === 'scan' || saved.phase === 'work') && typeof saved.after === 'string' && typeof saved.last === 'string'
        && Array.isArray(saved.rows) && saved.rows.every(x => plain(x.name) && Number.isFinite(x.age))) state = saved;
    } catch { /* an older cursor starts a fresh pass */ }
  }
  const stop = () => { r.stopped = 'time limit'; r.cursor = JSON.stringify(state); return end(); };
  const expired = () => deps.now() - start > p.max_seconds * 1000;
  const runsRoot = join(o.stateRoot, 'elans', 'runs');
  const isDir = (path: string) => { try { return lstatSync(path).isDirectory(); } catch { return false; } };
  if (state.phase === 'scan') {
    if (isDir(runsRoot)) for (const name of readdirSync(runsRoot).filter(plain).sort()) {
      if (name <= state.after) continue;
      if (expired()) return stop();
      const run = join(runsRoot, name);
      try { if (isDir(run)) state.rows.push({ name, age: Math.floor(lstatSync(run).mtimeMs) }); } catch { keep('could not be read'); }
      state.after = name;
    }
    state.rows.sort((a, b) => a.age - b.age || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    state.phase = 'work';
  }
  type Candidate = { dir: string; run?: string; key: string };
  const candidates = (root: string, prefix: string, run?: string): Candidate[] => {
    const names = readdirSync(root).filter(n => plain(n) && p.name_prefixes.some(x => n.startsWith(x))).map(n => join(root, n));
    const sims = join(root, RUN);
    if (isDir(sims)) names.push(...readdirSync(sims).filter(n => RUN_NAME.test(n)).map(n => join(sims, n)));
    return names.sort().map(dir => ({ dir, run, key: `${prefix}:${dir}` }));
  };
  let ready: { dir: string; bytes: number; run?: string }[] = [];
  const flush = (): boolean => {
    if (!ready.length) return true;
    let used: string;
    try { used = deps.inUse(); } catch (e) { r.refused = `processes could not be read: ${(e as Error).message}`; return false; }
    for (const { dir, bytes, run } of ready) {
      if (used.includes(basename(dir)) || (run && used.includes(basename(run)))) { keep('in use'); continue; }
      if (o.list && !o.list.named(dir) && o.apply) { keep('not listed before'); continue; }
      try {
        if (o.apply) for (const x of RUN_NAME.test(basename(dir)) ? readdirSync(dir).filter(n => n !== RUN_RECEIPT).map(n => join(dir, n)) : [dir]) removeAll(x);
        r.removed++; r.removedBytes += bytes; r.folders.push(dir);
      } catch { keep('could not be removed'); }
    }
    ready = [];
    return true;
  };
  const visit = (list: Candidate[]): 'time' | 'refused' | null => {
    for (const { dir, run, key } of list) {
      if (key <= state.last) continue;
      if (expired()) return flush() ? 'time' : 'refused';
      try {
        const s = lstatSync(dir);
        if (s.isDirectory() && s.uid === deps.uid && !(RUN_NAME.test(basename(dir)) && readdirSync(dir).every(n => n === RUN_RECEIPT))) {
          r.seen++;
          // Landing-check checkouts have a six-hour minimum even if the general policy is shorter.
          const idleHours = basename(dir).startsWith(CHECK) ? Math.max(6, p.idle_hours) : p.idle_hours;
          const { why, bytes } = look(dir, deps.now(), idleHours * HOUR, deps.durable ?? checkCommitDurable);
          if (why) keep(why); else ready.push({ dir, bytes, run });
        }
      } catch { keep('could not be read'); }
      state.last = key;
      if (ready.length >= p.batch && !flush()) return 'refused';
    }
    return null;
  };
  const finishVisit = (result: 'time' | 'refused' | null): TestFolderReceipt | null => {
    if (result === 'time') return stop();
    if (result === 'refused') return end();
    return null;
  };
  for (const root of roots) {
    if (state.last.startsWith('1:')) break;
    if (expired()) { if (!flush()) return end(); return stop(); }
    const done = finishVisit(visit(candidates(root, '0'))); if (done) return done;
  }
  for (const row of state.rows) {
    const run = join(runsRoot, row.name), prefix = `1:${String(row.age).padStart(16, '0')}:${row.name}`;
    if (state.last && `${prefix}:\uffff` <= state.last) continue;
    if (expired()) { if (!flush()) return end(); return stop(); }
    const bodies = join(run, 'bodies');
    if (!isDir(run) || !isDir(bodies)) continue;
    for (const body of readdirSync(bodies).filter(plain).sort()) {
      const bodyPrefix = `${prefix}:${body}`, dir = join(bodies, body), tmp = join(dir, 'tmp');
      if (state.last && `${bodyPrefix}:\uffff` <= state.last) continue;
      if (expired()) { if (!flush()) return end(); return stop(); }
      if (!isDir(dir) || !isDir(tmp)) continue;
      try { const done = finishVisit(visit(candidates(tmp, bodyPrefix, run))); if (done) return done; }
      catch { keep('could not be read'); }
      state.last = `${bodyPrefix}:\uffff`;
    }
    state.last = `${prefix}:\uffff`;
  }
  if (!flush()) return end();
  return end();
}

export const testFolderListPath = (stateRoot: string): string => join(stateRoot, 'loops', 'test-folders-listed.json');
export const testFolderReceiptPath = (stateRoot: string): string => join(stateRoot, 'loops', 'test-folders.json');
export function readTestFolderReceipt(file: string): TestFolderReceipt | null {
  try { const r = JSON.parse(readFileSync(file, 'utf8')) as TestFolderReceipt; return r.schema === 'test-folders-receipt/1' ? r : null; } catch { return null; }
}

/** `eln hand workspace gc --test-folders`: dry run · `--apply` · `--last` = the last receipt · `--last --detach` = and start the next pass. */
export async function testFoldersCommand(o: { apply?: boolean; last?: boolean; detach?: boolean; json?: boolean },
  at: { stateRoot?: string; policy?: TestFolderPolicy; deps?: TestFolderDeps } = {}): Promise<void> {
  const lock = await import('./hand-wt-age.js');
  const root = at.stateRoot ?? effectiveInstanceRoot(), deps = at.deps ?? liveTestFolderDeps, file = testFolderReceiptPath(root), locks = lock.loadHandWtAgePolicy();
  const say = (v: unknown) => { process.stdout.write(`${JSON.stringify(v, null, o.json ? 0 : 2)}\n`); };
  if (o.last) {
    const running = lock.handWtAgeRunning(file, locks);
    let started = false;
    if (o.detach && !running) {
      const child = spawnElanous(['hand', 'workspace', 'gc', '--test-folders', '--apply', '--json'], { detached: true, stdio: 'ignore' });
      child.on('error', () => { /* the next answer shows no new receipt */ });
      child.unref(); started = child.pid !== undefined;
    }
    const last = readTestFolderReceipt(file);
    say({ schema: 'test-folders-answer/1', running, started, last: last && { ...last, folders: undefined } });
    return;
  }
  if (o.apply && !lock.takeHandWtAgeLock(file, locks)) { say({ outcome: 'running' }); return; }
  try {
    // A pass names a folder first, and one that comes `listed_for_min` later at least removes it. A preview shows it and writes nothing.
    const list = openDeletionList(testFolderListPath(root), new Date(deps.now()), locks.listedForMin);
    const r = { ...runTestFolders({ apply: !!o.apply, policy: at.policy ?? loadTestFolderPolicy(), list, stateRoot: root, cursor: o.apply ? readTestFolderReceipt(file)?.cursor : undefined }, deps), ...(o.apply ? { waiting: list.waiting.length } : {}) };
    if (o.apply) { list.save(); mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(r)); renameSync(`${file}.tmp`, file); }
    say(r);
    if (r.refused) process.exitCode = 1;
  } finally { if (o.apply) lock.dropHandWtAgeLock(file); }
}
