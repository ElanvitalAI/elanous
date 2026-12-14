import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { smartMergeHandlers } from '../../../land-graph/smart-merge/body.js';
import { kitKnownPatterns, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export async function runBoardScene(universe: string, seed: number) {
  const root = join(universe, 'board');
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const git = (...args: string[]) => run(repo, ...args);
  const put = (text: string) => writeFileSync(join(repo, 'conflict.txt'), text + '\n');
  const commit = (message: string) => {
    git('add', '.');
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  run(root, 'init', '--bare', '-b', 'main', remote);
  run(root, 'clone', remote, repo);
  git('switch', '-c', 'main');
  git('config', 'user.name', 'Board test');
  git('config', 'user.email', 'board@localhost');
  put('base');
  const base = commit('base');
  git('switch', '-c', 'topic');
  put(`PR ${seed}`);
  const head = commit('PR change');
  git('push', 'origin', 'topic');
  git('switch', 'main');
  put(`main ${seed}`);
  const main = commit('main change');
  git('push', 'origin', 'main');
  git('switch', '-c', 'clean');
  writeFileSync(join(repo, 'unrelated.txt'), 'other car\n');
  const clean = commit('other car');
  git('switch', '-c', 'resolution', 'topic');
  const g = gitAt(repo);
  const conflict = g(['merge', '--no-commit', '--no-ff', main]);
  if (conflict.status !== 1 || !g(['ls-files', '-u']).stdout) throw Error('expected a real Git conflict');

  put(`PR ${seed}\nmain ${seed}`);
  commit('mechanical resolution');
  const landDir = join(root, 'land-graph');
  const env = { repo, remote: 'origin', mainBranch: 'main', landDir, ...kitKnownPatterns() };
  const publish = async (type: string, pushToPr?: boolean) => {
    const state = {
      target: { ok: true as const, pr: 1, head, branch: 'topic', body: '' },
      worktree: repo, git: g, main, ownBase: base, state: 'conflict' as const,
      conflicted: ['conflict.txt'], headMarkers: [], shared: [],
      resolutions: [{ path: 'conflict.txt', type, ok: true }],
      llmTries: 0, mainMoves: 0, moved: 0, checks: 'green' as const, checksDetail: 'synthetic green',
      outcome: 'unstarted' as const, intent: '', intentFrom: [], unresolved: [], ownerAsked: false, fixupTried: false,
    };
    const handlers = smartMergeHandlers(1, { ...env, pushToPr }, {
      resolvePr: async () => state.target,
      brain: () => null, checks: async () => ({ verdict: 'green', detail: 'synthetic green' }),
      exec: () => { throw Error('unexpected generator'); },
      card: () => { throw Error('unexpected card'); }, lesson: () => {}, now: Date.now,
    }, loadSmartMergeGraphPolicy(), state);
    return handlers['smart-merge-push']!({} as never);
  };

  const result = await publish('known:append-union');
  if (result.outcome !== 'ok') throw Error(JSON.stringify(result));
  const headUnchanged = run(remote, 'rev-parse', 'topic') === head;
  const file = (result.result as { receipt: string }).receipt;
  const receipt = JSON.parse(readFileSync(file, 'utf8'));
  const patchMeasured = receipt.pr === 1 && receipt.headBefore === head && receipt.main === main &&
    receipt.patch.includes(`+PR ${seed}`) && /^[a-f0-9]{64}$/.test(receipt.patchSha256);

  const ports = livePorts(parseLandTrainPolicy(loadLandTrainPolicyFile()), {
    repo, stateRoot: root, seatState: root, tools: root, ledgerFile: join(root, 'train.jsonl'),
    landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
  }, () => {});
  const car = { pr: 1, head, files: ['conflict.txt'], changedLines: 1, priorRefusals: 0, receipt: 'same-head-green' };
  const other = { ...car, pr: 2, head: clean, files: ['unrelated.txt'] };
  const built = await ports.build(main, [other, car]);
  const composed = !!built.commit && built.merged.length === 2 &&
    git('show', `${built.commit}:conflict.txt`) === `PR ${seed}\nmain ${seed}` &&
    git('show', `${built.commit}:unrelated.txt`) === 'other car';
  const landing = built.commit && await ports.land(car, { main, commit: built.commit, prs: { 1: head, 2: clean }, checks: 'synthetic' });
  const unpatchedLandingHeld = !!landing && !landing.landed && landing.held === true;
  const cleanCarComposed = (await ports.build(main, [other])).merged.length === 1;
  writeFileSync(file, JSON.stringify({ ...receipt, patch: receipt.patch + 'tampered' }));
  const tamperRejected = (await ports.build(main, [car])).conflicts.length === 1;
  const semantic = await publish('llm');
  const semanticRejected = semantic.outcome === 'fail' && (await ports.build(main, [car])).conflicts.length === 1;
  await publish('known:append-union');
  git('update-ref', 'refs/remotes/origin/main', clean);
  const staleRejected = (await ports.build(clean, [car])).conflicts.length === 1;
  const legacy = await publish('known:append-union', true);
  const legacyPush = legacy.outcome === 'ok' && run(remote, 'rev-parse', 'topic') !== head;
  return { headUnchanged, patchMeasured, composed, tamperRejected, semanticRejected, staleRejected, cleanCarComposed, unpatchedLandingHeld, legacyPush };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SMART-MERGE-AT-BOARD',
  title: 'Verified resolution patches compose into the train with the PR head unchanged',
  async run(ctx) {
    const result = await runBoardScene(ctx.universeRoot, ctx.seed);
    ctx.recorder.event('smart-merge-at-board', result);
    return Object.values(result).every(Boolean)
      ? { ok: true }
      : { ok: false, reason: 'Resolution receipt contract failed', diff: JSON.stringify(result) };
  },
}];
