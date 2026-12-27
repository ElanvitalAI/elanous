// SCREEN-BUILD-BEFORE-LANDING: a PR that changes the web screen lands after its merged tree built the screen (#55911 on 12-24 stopped main's for 40 min).
// The build takes minutes, so it runs beside the landings and never in one: the first look starts it, a later look reads what it said.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { webScreenBroken } from './main-web-build.js';
import { screenReachChanged } from './screen-reach.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

export type ScreenBuild = (commit: string) => Promise<{ rc: number; out: string } | undefined>;
/** `wait` = the build runs · `red` = it failed, with its words · `go` = built, no screen change, or not measured (`note`): the screen build of main sees that one. */
export type ScreenVerdict = { go: true; note?: string } | { go: false; wait: string } | { go: false; red: string };
interface Row { head: string; main: string; at: string; pid: number; state: 'running' | 'green' | 'red' | 'unmeasured'; out?: string }
export const screenBuildsPath = (root: string) => join(root, 'land-rail', 'screen-builds.json');

/** Whether `to` changes the screen since it left `from`; null when the two cannot be compared. */
export function screenChanged(repo: string, from: string, to: string): boolean | null {
  try {
    const started = Date.now();
    const read = () => spawnSync('git', ['diff', '--name-only', '--no-renames', `${from}...${to}`], { cwd: repo, encoding: 'utf8', timeout: FETCH_MS });
    let diff = read(), waited = 0;
    if (diff.status !== 0) { // the newest main may not be here yet
      const asked = Date.now();
      spawnSync('git', ['fetch', '-q', 'origin', 'refs/heads/main'], { cwd: repo, timeout: FETCH_MS });
      waited = Date.now() - asked;
      diff = read();
    }
    if (diff.status !== 0) return null;
    const files = diff.stdout.split('\n').filter(Boolean);
    if (!files.length) return false;
    if (files.some(file => file.startsWith('apps/pwa/'))) return true;
    return screenReachChanged(repo, from, to, files, started + waited);
  } catch { return null; }
}

/** The commit the landing will make of `head` on `main`; null when git cannot make it (the landing itself says why). */
function mergedCommit(repo: string, main: string, head: string): string | null {
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); return r.status === 0 ? r.stdout.split('\n')[0]!.trim() : ''; };
  const tree = git('merge-tree', '--write-tree', main, head);
  return tree ? git('commit-tree', tree, '-p', main, '-p', head, '-m', 'screen build before landing') || null : null;
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export function screenBeforeLand(root: string, repo: string, main: string, car: { pr: number; head: string }, build: ScreenBuild): ScreenVerdict {
  const changes = screenChanged(repo, main, car.head);
  if (changes === null) return { go: true, note: 'the changed screen files cannot be read' };
  if (!changes) return { go: true };
  const file = screenBuildsPath(root), rows = () => readJson<Record<string, Row>>(file) ?? {}, row = rows()[car.pr];
  // Landings beside the screen leave a build good. Another screen change makes it old: two PRs that are fine alone can break it together.
  if (row?.head === car.head && screenChanged(repo, row.main, main) === false) {
    if (row.state === 'green') return { go: true };
    if (row.state === 'red' && webScreenBroken(root, main, (a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo }).status === 0)) return { go: true, note: 'main itself cannot build its screen' };
    if (row.state === 'red') return { go: false, red: `Merged screen build failed:\n${row.out ?? ''}` };
    if (row.state === 'unmeasured') return { go: true, note: 'the screen build was not measured' };
    if (alive(row.pid)) return { go: false, wait: 'the screen of the merged tree is being built' };
  }
  const commit = mergedCommit(repo, main, car.head);
  if (!commit) return { go: true, note: 'the merged screen tree cannot be made' };
  const write = (state: Row['state'], out?: string) => {
    const all = Object.entries(rows()).filter(([pr]) => Number(pr) !== car.pr).slice(-KEEP);
    writeJsonAtomic(file, { ...Object.fromEntries(all), [car.pr]: { head: car.head, main, at: new Date().toISOString(), pid: process.pid, state, ...(out ? { out } : {}) } satisfies Row });
  };
  write('running');
  void build(commit).catch(() => undefined).then(result => {
    const now = rows()[car.pr];
    if (now?.head !== car.head || now.main !== main) return; // a newer head or a newer screen of main has its own build
    write(!result || !(result.rc < KILLED) ? 'unmeasured' : result.rc === 0 ? 'green' : 'red', result?.rc ? result.out.slice(-4000) : undefined);
  });
  return { go: false, wait: 'the screen of the merged tree is being built' };
}
const KILLED = 128; // not-policy: a shell's code for a build that a signal ended (no memory, a lost server)
const FETCH_MS = 10_000; // not-policy: asked while the merge lock is held; past it the change is «cannot be read» and the PR goes on
const KEEP = 60; // not-policy: a short history, one row for each PR
