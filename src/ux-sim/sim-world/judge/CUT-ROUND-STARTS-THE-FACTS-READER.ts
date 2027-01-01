import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PLAIN = 41001, PROVEN = 41002;

/** Runs in a process of its own, with its own HOME: the live context of the judge, cut where it is about to build its view. */
export async function measure(root: string, collect: boolean): Promise<string> {
  const [{ liveContext }, { TickBudgetExpired }, { boardVersion }, { addItem, setItem }, { butlerHome }] = await Promise.all([import('../../../judge-butler/live.js'),
    import('../../../kit/tick-clock/index.js'), import('../../../release-loop/board-version.js'), import('../../../release-loop/checklist.js'), import('../../../judge-butler/memory.js')]);
  const version = boardVersion();
  if (collect) for (const [id, evidence] of [['PLAIN', `#${PLAIN} merged`], ['PROVEN', `#${PROVEN} merged\nE4 test — runId x · rc 0`]] as const) {
    addItem(version, { id, title: id, owner: 'OP', priority: 'P2', body: id, doneCriterion: 'The focused test passes', source: 'scene' } as never);
    setItem(version, id, { status: 'yellow', evidence }, 'OP');
  }
  let cut = false;
  try {
    const live = await liveContext(new Date(), { admit: name => name !== 'collect.view', ...(collect ? { collect: { budgetSec: 60, hardBudgetSec: 60, carryMaxMin: 60 } } : {}) }, 1);
    live.close();
  } catch (error) { if (!(error instanceof TickBudgetExpired)) throw error; cut = true; }
  const file = join(butlerHome(root), 'facts-reader', 'wanted.json');
  return JSON.stringify({ cut, wanted: existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { prs: number[] }).prs : null });
}

/** S: 12-29 00:43–02:04 every full round was cut. The reader of missing facts starts in the last step of a round, so 2,200 pull requests stayed unread.
 *  Ask: a round that is cut right after collecting has written the reading list, the cell with a proof first. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUT-ROUND-STARTS-THE-FACTS-READER',
  title: 'A judge round that is cut after collecting has started the reader of the missing facts',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), root = join(home, '.elanous'), repo = join(home, 'elanous-hq/repo.git');
    mkdirSync(root, { recursive: true }); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'base'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
    for (const pr of [PLAIN, PROVEN]) git('commit', '-q', '--allow-empty', '-m', `part ${pr} (#${pr})`);
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const ask = (dir: string, collect: boolean) => {
      const script = `import { measure } from ${JSON.stringify(import.meta.url)}; console.log(await measure(process.env.ELANOUS_STATE_DIR, ${collect})); process.exit(0)`;
      const child = spawnSync(process.execPath, ['-e', script], { cwd: repo, env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, encoding: 'utf8', timeout: 100_000 });
      return child.stdout.trim().split('\n').at(-1) || `exit ${child.status} ${child.stderr.trim().slice(-600)}`;
    };
    const round = ask(root, true);
    ctx.recorder.event('judge.cut-round-reader', { round });
    if (round !== JSON.stringify({ cut: true, wanted: [PROVEN, PLAIN] })) return simWorldFailure('a round that was cut left no reading list, proven cell first', round);
    // Edge: somebody who only looks at the judge's view (a command, another loop) starts nothing.
    const looker = join(home, 'looker'); mkdirSync(looker, { recursive: true });
    const look = ask(looker, false);
    return look === JSON.stringify({ cut: true, wanted: null }) ? { ok: true } : simWorldFailure('a reader of the view started the facts reader', look);
  },
}];
