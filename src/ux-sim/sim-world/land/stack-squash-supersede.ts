import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { releaseStacks, stackHeadInMain, type StackPair } from '../../../land-graph/train/stacks.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STACK-SQUASH-SUPERSEDE',
  title: 'Close squash-contained stack children and release children with their own changes',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'stack-fixture');
    mkdirSync(repo, { recursive: true });
    const git = gitAt(repo);
    const run = (args: string[]) => {
      const result = git(args);
      return { ok: result.status === 0, out: (result.stdout ?? '').trim() };
    };
    const checked = (...args: string[]) => {
      const result = run(args);
      if (!result.ok) throw new Error(`Fixture Git command failed: ${args.join(' ')}`);
      return result.out;
    };
    const commit = (file: string, content: string) => {
      writeFileSync(join(repo, file), content);
      checked('add', file);
      checked('-c', 'user.name=Simulation', '-c', 'user.email=sim@example.invalid', 'commit', '-m', file);
      return checked('rev-parse', 'HEAD');
    };
    checked('init');
    const base = commit('base', 'shared ancestor');
    commit('absorbed', 'first change');
    const absorbed = commit('also-absorbed', 'second change');
    const unique = commit('unique', 'still owned by the PR');
    checked('switch', '--detach', base);
    checked('restore', '--source', absorbed, '--staged', '--worktree', '.');
    const main = commit('main-only', 'unrelated main change');
    const selfContained = stackHeadInMain(run, main, absorbed);
    const uniqueContained = stackHeadInMain(run, main, unique);

    const heads = new Map([[42986, absorbed], [42987, unique]]);
    let pairs: readonly StackPair[] = [...heads.keys()].map(child => ({ base: 43001, child, note: '', needsMerge: false }));
    const closed: { child: number; note: string }[] = [];
    const repaired: number[] = [];
    const queued: number[] = [];
    const result = releaseStacks({
      read: () => [...pairs],
      write: (_before, after) => { pairs = after; },
      baseLanded: () => true,
      closeSuperseded(child, note) {
        if (!stackHeadInMain(run, main, heads.get(child)!)) return 'unchanged';
        closed.push({ child, note });
        return 'closed';
      },
      retarget: () => true,
      needsMerge: child => { repaired.push(child); },
      green: () => true,
      queue: { read: () => [], take: () => {}, requeue: rows => { queued.push(...rows.map(row => row.pr)); } },
      ledger: event => ctx.recorder.event(String(event.event), event),
    });
    const evidence = { selfContained, uniqueContained, closed, repaired, queued, result, pairs };
    ctx.recorder.event('stack-squash-supersede.result', evidence);
    return selfContained && !uniqueContained && closed.length === 1 && closed[0]?.child === 42986 &&
      closed[0].note.startsWith('Superseded:') && repaired.join() === '42987' && queued.join() === '42987' &&
      result.released.join() === '42987' && result.waiting.length === 0 && pairs.length === 0
      ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  },
}];
