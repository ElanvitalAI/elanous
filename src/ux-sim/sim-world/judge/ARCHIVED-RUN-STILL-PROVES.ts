import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a1'.repeat(20), DAY = 24 * 60 * 60_000;

/** Runs in a process of its own, with its own HOME: the real desk ends and archives runs, then the live context of the judge is asked what it knows. */
export async function measure(): Promise<string> {
  const [{ liveContext }, { boardVersion }, { liveDeskStore, liveDispatch, loadJobKinds }, { archiveKeepMs, finish, submit }] = await Promise.all([
    import('../../../judge-butler/live.js'), import('../../../release-loop/board-version.js'), import('../../../kit/gate-desk/live.js'), import('../../../kit/gate-desk/index.js')]);
  const root = process.env.ELANOUS_STATE_DIR!, version = boardVersion(), store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.now();
  const run = (cell: string, over: { by?: string; version?: string; rc?: number } = {}) => {
    const ended = now - archiveKeepMs(kinds.desk) - DAY;
    const job = submit(store, kinds, { kind: 'sim-scene', by: over.by ?? 'JUDGE-BUTLER', params: { cell, version: over.version ?? version, pr: '41001', head: HEAD, world: 'judge', scene: `SCENE-${cell}` } }, ended).job;
    store.write({ ...job, status: 'running' });
    finish(store, job.key, job.attempt, { rc: over.rc ?? 0, simHead: HEAD }, ended);
  };
  run('PASSED'); run('RED', { rc: 1 }); run('OLD-VERSION', { version: '0.0.1' }); run('SOMEBODY-ELSE', { by: 'OP' });
  const { removed } = liveDispatch(root, now, { room: () => [], launch: () => null });
  const live = await liveContext(new Date(now), {}, 1);
  const known = live.ports.simLinks!.cells();
  live.close();
  return JSON.stringify({ archived: removed, left: store.list().length, known });
}

/** S: 12-29 02:30 the desk began to archive ended runs after a day; 1,010 passed scene runs of 686 cells left its live list in the first minutes.
 *  The judge read the live list only, so those runs could no longer be put on their cells, and a proof line that named one could not be checked.
 *  Ask: a passed run is known to the judge after it was archived; a red one, one of another version and one of another requester are not. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ARCHIVED-RUN-STILL-PROVES',
  title: 'The judge knows a passed scene run after the desk has archived it',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), root = join(home, '.elanous'), repo = join(home, 'elanous-hq/repo.git');
    mkdirSync(root, { recursive: true }); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'base'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const script = `import { measure } from ${JSON.stringify(import.meta.url)}; console.log(await measure()); process.exit(0)`;
    const child = spawnSync(process.execPath, ['-e', script], { cwd: repo, env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, encoding: 'utf8', timeout: 100_000 });
    const got = child.stdout.trim().split('\n').at(-1) || `exit ${child.status} ${child.stderr.trim().slice(-600)}`;
    ctx.recorder.event('judge.archived-run', { got });
    return got === JSON.stringify({ archived: 4, left: 0, known: ['PASSED'] }) ? { ok: true } : simWorldFailure('the judge does not know exactly the passed run', got);
  },
}];
