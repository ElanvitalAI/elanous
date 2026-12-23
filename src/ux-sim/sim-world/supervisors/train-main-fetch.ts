// TRAIN-MAIN-FETCH — 12-23 17:46: the landing train threw away a take of eight cars because another fetch held the ref for a moment, and the
// ledger row did not say why. Real: the train's own read of main, git and a held ref lock. Given: two small repositories, and when the lock leaves.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { fetchedMain } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** `heldFor` = how many of our fetches meet the other process's lock. */
function read(root: string, heldFor: number) {
  const env: NodeJS.ProcessEnv = { ...process.env }; for (const key of GIT_LOCATION_ENV_KEYS) delete env[key];
  const remote = join(root, 'remote'), repo = join(root, 'repo'), lock = join(repo, '.git/refs/remotes/origin/main.lock');
  mkdirSync(root, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const land = (name: string) => { git(remote, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', name); return git(remote, 'rev-parse', 'HEAD'); };
  git(root, 'init', '-q', '-b', 'main', remote); land('old'); git(root, 'clone', '-q', remote, repo); const tip = land('new');
  let fetches = 0, answer = '', why = '';
  const run = (at: string, args: readonly string[]) => {
    if (args[0] === 'fetch' && ++fetches <= heldFor) writeFileSync(lock, ''); else rmSync(lock, { force: true });
    const r = spawnSync('git', ['-C', at, ...args], { encoding: 'utf8', env }); return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  try { answer = fetchedMain(repo, run); } catch (error) { why = String(error); }
  return { tip: answer === tip, answer, fetches, why };
}
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'HELD-ONCE': { title: 'Another fetch holds the ref for a moment: the train reads the new main on its next try', run: root => {
    const r = read(root, 1); return (r.tip && r.fetches === 2) || r; } },
  'HELD-ALL-ALONG': { title: 'The ref never comes free: the train stops with the words of git and never takes the old main for the new one', run: root => {
    const r = read(root, 99); return (r.answer === '' && r.fetches === 3 && r.why.includes('could not fetch origin/main: ') && r.why.includes('cannot lock ref')) || r; } },
  'FREE': { title: 'Nobody else fetches: one fetch, as before', run: root => {
    const r = read(root, 0); return (r.tip && r.fetches === 1) || r; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): string | null => { const r = CASES[name]!.run(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `TRAIN-MAIN-FETCH-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('train-main-fetch', { ok: !red }); return red ? simWorldFailure('one moment of another fetch cost the train its take', red) : { ok: true }; } }));
