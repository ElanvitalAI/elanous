import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { compareArgVariantRuns, loadArgVariantAbPolicy, type ArgVariantTrialResult } from '../../../graph-runner/arg-variant-ab.js';
import type { InProcessHandler } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-RESULT-ENV-OUT', title: 'Pre-work stops are excluded from paired comparison',
  async run(ctx) {
    const graph = join(import.meta.dir, '../../../../graphs/goal-flow/body-wrap.yaml');
    const run = async (stop: string, seed: number): Promise<ArgVariantTrialResult> => {
      const handlers: Record<string, InProcessHandler> = {};
      for (const node of ['pick', 'place', 'prepare', 'author', 'start', 'work', 'check', 'rejudge', 'triage', 'commit', 'push', 'pr', 'decide', 'again'])
        handlers[`wrap-${node}`] = () => ({ ok: true, outcome: node === stop ? 'fail' : 'ok' });
      const state = await runGraph(graph, { deps: { root: join(ctx.universeRoot, String(seed), stop), inProcessHandlers: handlers }, quiet: true });
      return { seed, ok: state.status === 'done', status: state.status, throughput: 1, path: state.path };
    };
    const baseline = await Promise.all(['pick', 'place', 'prepare', 'start', 'work'].map((stop, i) => run(stop, i + 1)));
    const candidate = await Promise.all(['work', 'work', 'work', 'work', 'work'].map((stop, i) => run(stop, i + 11).then(row => ({ ...row, seed: i + 1 }))));
    assert.deepEqual(baseline.map(row => row.path.includes('work')), [false, false, false, false, true]);
    const policy = loadArgVariantAbPolicy();
    const result = compareArgVariantRuns(baseline, candidate, policy, 'body-wrap');
    assert.equal(result.comparison.runs, 1);
    assert.equal(result.verdict, 'tie');
    const tooFew = compareArgVariantRuns(baseline, candidate, { ...policy, minTrials: 2 }, 'body-wrap');
    assert.equal(tooFew.verdict, 'invalid');
    assert.equal(tooFew.promote, false);
    ctx.recorder.event('pre-work-excluded', { runs: result.comparison.runs, verdict: result.verdict });
    return { ok: true };
  },
}];
