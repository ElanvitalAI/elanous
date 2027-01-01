// AN-INNER-COPY-GOES-WITH-ITS-BODY. S: every finished folder of a body goes from a rented server once HQ holds its commit. C: two kinds of folder were in no
// list. A child harness makes its own work copy under <state>/worktrees/capsule-*/, and only a command that asks GitHub cleaned those; a rented server has no
// login there, so all stayed. A merge run that is cut off leaves /tmp/head-move-remote-*. On 01-01 24 servers held 837 and 202 of them.
// Q: how do they go without a second cleaner? A: they are ordinary roots of the clean-up that is here (capsule-workspace-gc.ts): idle, no process, nothing
// unsaved, the commit held at HQ, the record written before. HQ names the servers (host-room.yaml#leftover_copies_host); not told = nothing is looked at.
// 세 얼굴: 관측 = `eln capsule ws ls`, each copy with its reason / 판단 근거 = the inspection of the clean-up / 수복과 인계 = the commit goes to the fleet's store, HQ fetches it
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debug } from '../debug/log.js';

/** HQ tells a server with its clean-up that these copies count. */
export const LEFTOVER_ENV = 'ELANOUS_LEFTOVER_COPIES';
const TMP = ['/tmp', '/var/tmp'], HOUR = 3_600_000; // not-policy: where mkdtemp makes such a folder · an hour in ms
const QUIET_MS = 3 * HOUR; // not-policy: a merge run ends long before
const A_START = 1, LOOK_MS = 10_000; // not-policy: a new run waits for no more than one folder, and no longer than this for the look
const HEAD_MOVE = /^head-move-remote-[A-Za-z0-9]{6}$/u;
const COPY = /\/(?:worktrees\/capsule-[\w.-]+\/[\w.-]+\.worktrees\/[^/]+|head-move-remote-[A-Za-z0-9]{6}\/(?:main-types|land-graph\/smart-merge\/wt\/[^/]+))$/u;
export const isLeftoverCopy = (path: string): boolean => COPY.test(path);

const git = (cwd: string, ...args: string[]) => gitFor(undefined, cwd, ...args);
const gitFor = (timeout: number | undefined, cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
const folders = (dir: string): string[] => {
  try { return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(dir, e.name)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') debug.log('capsule-workspace', 'leftover-unreadable', { dir, error: String(e) }); return []; }
};
const ours = (dir: string): boolean => lstatSync(dir).uid === process.getuid?.();

/** Is this folder in the arguments or the environment of a program? A merge run works in another folder and knows its own only by name. null = not readable. */
function namedByProgram(dir: string): boolean | null {
  let read = 0;
  try {
    for (const pid of readdirSync('/proc').filter(n => /^\d+$/u.test(n) && Number(n) !== process.pid)) {
      try { if (lstatSync(`/proc/${pid}`).uid !== process.getuid?.()) continue; if (['cmdline', 'environ'].some(f => readFileSync(`/proc/${pid}/${f}`, 'utf8').includes(dir))) return true; read++; }
      catch { /* it ended, or it is a login service that shows nothing: no run of ours */ }
    }
  } catch (e) { debug.log('capsule-workspace', 'programs-unreadable', { error: String(e) }); return null; }
  return read ? false : null;
}
export interface LeftoverPorts { tmp?: readonly string[]; named?: (dir: string) => boolean | null }
const headMoves = (p: LeftoverPorts): string[] => (p.tmp ?? TMP).flatMap(folders).filter(d => HEAD_MOVE.test(d.split('/').at(-1)!) && ours(d) && (p.named ?? namedByProgram)(d) === false);

/** The folders whose children are such copies, for the clean-up to look into. Only read. */
export const leftoverRoots = (stateRoot: string, p: LeftoverPorts = {}): string[] => [
  ...folders(join(stateRoot, 'worktrees')).filter(d => /\/capsule-[^/]+$/u.test(d)).flatMap(folders).filter(d => d.endsWith('.worktrees')),
  ...headMoves(p).flatMap(d => [d, join(d, 'land-graph/smart-merge/wt')]).filter(d => existsSync(d)),
];

/** HQ fetches a commit by its id from the fleet's own checkout. These copies belong to other repositories of the server, so their commit goes there first. */
export function lendToFleet(copies: readonly string[], fleetRepo: string): void {
  if (!existsSync(join(fleetRepo, '.git'))) return;
  for (const copy of copies) {
    const id = git(copy, 'rev-parse', '--verify', 'HEAD^{commit}').stdout.trim(), at = git(copy, 'rev-parse', '--git-common-dir').stdout.trim();
    if (!/^[0-9a-f]{40}$/u.test(id) || !at || git(fleetRepo, 'cat-file', '-e', `${id}^{commit}`).status === 0) continue;
    const r = git(fleetRepo, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack', resolve(copy, at), id);
    if (r.status !== 0) debug.log('capsule-workspace', 'leftover-not-lent', { copy, id, error: r.stderr.slice(0, 200) });
  }
}

/** What a merge run does first: folders of earlier runs that were cut off go, but only where nothing is lost. A copy with an edit, a strange ignored file or a
 *  commit no remote branch has keeps its folder: the clean-up above takes that one after HQ has the commit. */
export function clearEndedHeadMoves(ignoredWork: (copy: string, ignored: readonly string[]) => readonly string[], now = Date.now(), p: LeftoverPorts = {}): string[] {
  const gone: string[] = [], until = performance.now() + LOOK_MS, left = () => Math.max(1, Math.round(until - performance.now()));
  for (const dir of (p.tmp ?? TMP).flatMap(folders).filter(d => HEAD_MOVE.test(d.split('/').at(-1)!) && ours(d) && now - lstatSync(d).mtimeMs > QUIET_MS)) {
    if (gone.length >= A_START || performance.now() >= until) break;
    if ((p.named ?? namedByProgram)(dir) !== false) continue;
    const copies = [...folders(join(dir, 'land-graph/smart-merge/wt')), join(dir, 'main-types')].filter(d => existsSync(d));
    const nothing = copies.every(copy => {
      if (!lstatSync(join(copy, '.git'), { throwIfNoEntry: false })?.isFile()) return false;
      const status = gitFor(left(), copy, 'status', '--porcelain', '--ignored=matching', '-z'), own = gitFor(left(), copy, 'rev-list', '--count', 'HEAD', '--not', '--remotes'), seen = status.stdout.split('\0').filter(Boolean);
      return status.status === 0 && own.status === 0 && own.stdout.trim() === '0' && seen.every(l => l.startsWith('!! ')) && !ignoredWork(copy, seen.map(l => l.slice(3))).length;
    });
    if (!nothing) continue;
    const kept = copies.filter(copy => git(resolve(copy, git(copy, 'rev-parse', '--git-common-dir').stdout.trim()), 'worktree', 'remove', '--force', copy).status !== 0);
    if (kept.length) { debug.log('capsule-workspace', 'leftover-stays', { dir, kept }); continue; }
    rmSync(dir, { recursive: true, force: true }); gone.push(dir);
  }
  return gone;
}
