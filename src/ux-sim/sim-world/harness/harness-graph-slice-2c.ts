// Done when: a failed gate is reworked and merged by the graph driver, without the old landing loop.
// Done when: run-recover@1 sends a lock race and its dependent to rerun via decideNextRun.
// Done when: si-pipeline declares both evidence and refine as executable graph nodes.
// Done when: the graph driver and orchestrator no longer contain the legacy landing-loop state or function.
import { readFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { runScenario } from '../../../self-implement/stages/parity.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-GRAPH-SLICE-2C',
  title: 'Graph landing recovery and pipeline evidence run through graph nodes',
  async run(ctx) {
    const failures: Array<{ reason: string; actual: unknown }> = [];
    const check = (reason: string, actual: unknown, expected: unknown) => {
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      ctx.recorder.event('check', { reason, actual, expected, ok });
      if (!ok) failures.push({ reason, actual });
    };
    const priorState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
    try {
      await Promise.all([import('../../../self-implement/graph-stage-units.js'), import('../../../task-orchestrator/surfaces/self-implement.js')]);
      const walk = await runScenario({ gateResults: [false, true], options: { autoMerge: true } }, runSelfImplement);
      for (const step of walk.walk) ctx.recorder.step(step);
      check('gate rework does not land through the graph', { walk: walk.walk.filter(step => !/^(evidence|refine)@/.test(step)), stage: walk.stage, merged: walk.merged }, {
        walk: ['implement@0', 'gate@0', 'rework@1', 'implement@1', 'gate@1', 'review@1', 'open-pr@1', 'merge@1'],
        stage: 'merged', merged: true,
      });
      const state = await runGraph(join(process.cwd(), 'graphs/units/run-recover.yaml'), {
        runId: 'scene-recover', deps: { root: ctx.universeRoot }, input: { ask: 'what next', prior: {}, context: { results: [
          { taskId: 'a', feature: 'a', status: 'done', stage: 'merged', merged: true },
          { taskId: 'b', feature: 'b', status: 'failed', stage: 'error', error: { code: 'SELF_IMPL_FAILED', message: "error: cannot lock ref 'refs/remotes/origin/main': is at abc123" } },
          { taskId: 'c', feature: 'c', status: 'cancelled', error: { code: 'DEP_FAILED', message: 'dependency failed' } },
        ] } },
      });
      const result = JSON.parse(String(state.nodes[0]?.output ?? '{}')) as { result?: { action?: string; rerunnable?: string[] }; evidence?: { source?: string } };
      ctx.recorder.event('recovery', { path: state.path, result });
      check('run-recover does not rerun lock race and dependent via decideNextRun', {
        exit: state.path.at(-1), action: result.result?.action, rerunnable: result.result?.rerunnable?.slice().sort(), source: result.evidence?.source,
      }, { exit: 'rerun', action: 'relaunch', rerunnable: ['b', 'c'], source: 'decideNextRun' });
      const graph = readGraphFile(join(process.cwd(), 'graphs/units/si-pipeline/si-pipeline.yaml')) as { nodes: Array<{ node_id: string; recipe?: string }> };
      const nodes = graph.nodes.filter(n => ['evidence', 'refine'].includes(n.node_id) && n.recipe && n.recipe !== 'none').map(n => n.node_id).sort();
      check('si-pipeline lacks executable evidence and refine nodes', { nodes, visited: [...new Set(walk.walk.map(s => s.split('@')[0]).filter(s => s === 'evidence' || s === 'refine'))].sort() }, { nodes: ['evidence', 'refine'], visited: ['evidence', 'refine'] });
      const sources = ['src/self-implement/stages/si-engine.ts', 'src/self-implement/orchestrator.ts'].map(p => readFileSync(join(process.cwd(), p), 'utf8')).join('\n');
      check('legacy landing-loop code remains in the driver or orchestrator', ['runLegacyLandLoop', 'pendingLandFromRework'].filter(s => sources.includes(s)), []);
      const failure = failures[0];
      return failure ? { ok: false, reason: failure.reason, diff: `${failure.reason}: observed ${JSON.stringify(failure.actual)}` } : { ok: true };
    } finally {
      if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorState;
    }
  },
}];
