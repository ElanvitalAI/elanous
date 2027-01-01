import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65576-PROOF',
  title: 'Release graph notices and the packed service route coexist',
  async run(ctx) {
    const graph = parse(ctx.readProduct('graphs/release/release-loop.yaml')) as {
      nodes: Array<{ id: string; notify?: { on?: string[] } }>;
    };
    const recipes = parse(ctx.readProduct('graphs/release/recipes.yaml')) as Record<string, { timeout_ms?: number }>;
    const notices = graph.nodes.filter((node) => Array.isArray(node.notify?.on)
      && node.notify.on.length === 1 && node.notify.on[0] === 'fail').map((node) => node.id);
    if (JSON.stringify(notices) !== JSON.stringify(['gate', 'pwa', 'prepare', 'pwa-formal-update', 'desktop-win-verdict'])
      || recipes.gate?.timeout_ms !== 14_400_000 || recipes.pwa?.timeout_ms !== 1_800_000
      || recipes.prepare?.timeout_ms !== 1_800_000 || recipes['pwa-formal-update']?.timeout_ms !== 1_800_000) {
      return simWorldFailure('Release fail notices or timeouts differ', 'Release fail notices or timeouts differ');
    }
    const repo = resolve(import.meta.dir, '../../../..');
    // source: 내부 문서 `SIMKIT`
    const testTimeoutMs = 120_000;
    for (const file of ['scripts/release-loop/release-loop-graph.test.ts', 'scripts/release-loop/release-loop-graph-structure.test.ts']) {
      const result = spawnSync(process.execPath, ['test', file, '-t', 'graph recipes carry fail notices and measured long-node timeouts'], {
        cwd: repo, encoding: 'utf8', timeout: testTimeoutMs,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
        return simWorldFailure(`${file}: ${result.error?.message ?? output.slice(-1200)}`, 'Release graph regression test failed');
      }
    }
    const graphPath = resolve(repo, 'graphs/release/release-loop.yaml');
    const state = await runGraph(graphPath, {
      dryRun: true,
      input: { version: '9.9.9', previousVersion: '0.2.3' },
      deps: { root: join(ctx.universeRoot, 'graph'), runBash: async () => { throw new Error('Dry run executed a command'); } },
    });
    const prepare = state.path.indexOf('prepare');
    if (state.status !== 'awaiting-approval' || state.executed !== 0 || prepare < 0
      || state.path[prepare + 1] !== 'packed-service' || state.path[prepare + 2] !== 'upgrade') {
      return simWorldFailure(`Unexpected dry-run route: ${JSON.stringify({ status: state.status, executed: state.executed, path: state.path })}`, 'Unexpected dry-run route');
    }
    ctx.recorder.event('release.route.verified', { failNotices: notices.length, packedService: true });
    return { ok: true };
  },
}];
