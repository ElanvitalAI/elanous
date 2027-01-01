// TRAIN-MAIN-FETCH — 12-23 17:46: the landing train threw away a take of eight cars because another fetch held the ref for a moment, and the
// ledger row did not say why. Real: the train's own read of main, git and a held ref lock. Given: two small repositories, and when the lock leaves.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { fetchedMain, readInTurn } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** `heldFor` = how many of our fetches meet the other process's lock. */
async function read(root: string, heldFor: number) {
  const env: NodeJS.ProcessEnv = { ...process.env }; for (const key of GIT_LOCATION_ENV_KEYS) delete env[key];
  const remote = join(root, 'remote'), repo = join(root, 'repo'), lock = join(repo, '.git/refs/remotes/origin/main.lock');
  mkdirSync(root, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const land = (name: string) => { git(remote, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', name); return git(remote, 'rev-parse', 'HEAD'); };
  git(root, 'init', '-q', '-b', 'main', remote); land('old'); git(root, 'clone', '-q', remote, repo); const tip = land('new');
  let fetches = 0, answer = '', why = '';
  // The caller's own work goes on while git runs: a turn of the clock comes between the question and its answer.
  let wentOn = false; const clock = setTimeout(() => { wentOn = true; }, 0); // wait-reason: the caller's next turn
  const run = (at: string, args: readonly string[]) => {
    if (args[0] === 'fetch' && ++fetches <= heldFor) writeFileSync(lock, ''); else rmSync(lock, { force: true });
    return new Promise<{ status: number; stdout: string; stderr: string }>(done => execFile('git', ['-C', at, ...args], { encoding: 'utf8', env }, (error, stdout, stderr) => done({ status: error ? 1 : 0, stdout, stderr })));
  };
  try { answer = await fetchedMain(repo, run); } catch (error) { why = String(error); } finally { clearTimeout(clock); }
  return { wentOn, tip: answer === tip, answer, fetches, why };
}
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'HELD-ONCE': { title: 'Another fetch holds the ref for a moment: the train reads the new main on its next try', run: async root => {
    const r = await read(root, 1); return (r.wentOn && r.tip && r.fetches === 2) || r; } },
  'HELD-ALL-ALONG': { title: 'The ref never comes free: the train stops with the words of git and never takes the old main for the new one', run: async root => {
    const r = await read(root, 99); return (r.answer === '' && r.fetches === 3 && r.why.includes('could not fetch origin/main: ') && r.why.includes('cannot lock ref')) || r; } },
  'FREE': { title: 'Nobody else fetches: one fetch, as before', run: async root => {
    const r = await read(root, 0); return (r.wentOn && r.tip && r.fetches === 1) || r; } },
  'ASKED-TOGETHER': { title: 'Three cars ask at once and one asks later: no two reads overlap and nobody gets an answer older than its question', run: async () => {
    let begun = 0, open = 0, most = 0, fail = true;
    const ask = readInTurn(async () => { const mine = ++begun; most = Math.max(most, ++open); await new Promise(r => setTimeout(r, 5)); open--; if (fail) { fail = false; throw Error('lost'); } return mine; });
    const first = ask().catch(() => 'lost'), rest = [ask(), ask()];
    const got = [await first, ...await Promise.all(rest), await ask()], want = ['lost', 2, 2, 3];
    return (most === 1 && JSON.stringify(got) === JSON.stringify(want)) || { most, got }; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = async (name: string, root: string): Promise<string | null> => { const r = await CASES[name]!.run(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `TRAIN-MAIN-FETCH-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('train-main-fetch', { ok: !red }); return red ? simWorldFailure('one moment of another fetch cost the train its take', red) : { ok: true }; } }));
