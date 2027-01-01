// Synthetic landing receipts do not establish the live PR's pregate or landing state.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46591-PROOF',
  title: 'Market graph repair survives main and requires a green receipt for the repaired head',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const test = spawnSync(process.execPath, ['test', 'src/graph-runner/capability-providers/market-data/free-graph-cli.test.ts'],
      { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    if (test.status !== 0 || !`${test.stdout}${test.stderr}`.includes('2 pass')) {
      return simWorldFailure(String(test.stderr).slice(-3000), 'market graph entrypoint tests did not pass');
    }

    const gitRoot = join(ctx.universeRoot, 'merge-fixture');
    mkdirSync(gitRoot, { recursive: true });
    const git = (...args: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: gitRoot, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`fixture git ${args[0]} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    writeFileSync(join(gitRoot, 'pr.txt'), 'old\n');
    writeFileSync(join(gitRoot, 'main.txt'), 'old\n');
    git('add', '.'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'repair');
    writeFileSync(join(gitRoot, 'pr.txt'), 'typed-fetch\n');
    git('add', '.'); git('commit', '-qm', 'PR repair');
    git('checkout', '-q', 'main');
    writeFileSync(join(gitRoot, 'main.txt'), 'new-main\n');
    git('add', '.'); git('commit', '-qm', 'main change');
    const main = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'repair'); git('merge', '-q', '--no-edit', 'main');
    const head = git('rev-parse', 'HEAD');
    git('merge-base', '--is-ancestor', main, head);
    if (git('show', 'HEAD:pr.txt') !== 'typed-fetch' || git('show', 'HEAD:main.txt') !== 'new-main') {
      return simWorldFailure(head, 'merge lost a parent behavior');
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 46591, head, receiptHead: 'a'.repeat(40), files: ['src/graph-runner/capability-providers/market-data/free-graph-cli.test.ts'] });
      await world.tick();
      if (world.lastClass(46591) !== 'stale-head' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'stale receipt admitted');
      pr.receiptHead = head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(46591) !== 'baseline-failing-focused' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'red receipt admitted');
      pr.focused = { pass: 2, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(46591) !== 'merge-conflict' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'conflict admitted');
      delete world.hooks.landResult;
      pr.head = 'b'.repeat(40);
      await world.tick();
      if (world.lastClass(46591) !== 'stale-head' || world.merges.size) return simWorldFailure(JSON.stringify(world.ledger()), 'new head reused old receipt');
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(46591) !== 1 || world.violations.length) return simWorldFailure(JSON.stringify(world.ledger()), 'green head did not land exactly once');
      ctx.recorder.event('land.repair.46591', { stale: 'blocked', red: 'blocked', conflict: 'blocked', greenMerges: 1 });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
