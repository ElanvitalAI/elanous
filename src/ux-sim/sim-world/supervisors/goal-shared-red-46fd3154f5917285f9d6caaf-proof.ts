import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-46FD3154F5917285F9D6CAAF-PROOF',
  title: 'Release story follows vault note for every outcome',
  async run(ctx) {
    try {
      for (const vault of ['ok', 'fail', 'error'] as const) {
        for (const story of ['ok', 'fail', 'error'] as const) {
          const root = join(ctx.universeRoot, `${vault}-${story}`);
          const calls: string[] = [];
          const deps: NonNullable<GraphRunOptions['deps']> = {
            root,
            log: () => {},
            runBash: async (_body, options) => {
              const context = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string };
              const node = context.nodeId;
              calls.push(node);
              const outcome = node === 'vault-note' ? vault : node === 'release-story' ? story : node === 'gate-cutover-switch' ? 'legacy' : 'ok';
              const output = node === 'cutoff' ? { outcome, cutoff: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } } : { outcome, verdict: outcome === 'ok' ? 'pass' : 'fail' };
              return { exitCode: outcome === 'fail' ? 1 : outcome === 'error' ? 2 : 0, stdout: JSON.stringify(output) + '\n', stderr: '' };
            },
          };
          let state = await runGraph(graph, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps });
          if (state.status === 'awaiting-approval') {
            decideGraphApproval(state.graphId, state.runId, 'approved', 'fixture', root);
            state = await runGraph(graph, { resumeRunId: state.runId, deps });
          }
          const actual = state.path.slice(state.path.indexOf('vault-note'), state.path.indexOf('ops-upgrade') + 1);
          if (state.status !== 'done' || JSON.stringify(actual) !== JSON.stringify(['vault-note', 'release-story', 'ops-upgrade']) || calls.filter(n => n === 'release-story').length !== 1) {
            throw new Error(`${vault}/${story}: status=${state.status} path=${JSON.stringify(actual)} storyCalls=${calls.filter(n => n === 'release-story').length}`);
          }
          ctx.recorder.event('release.route', { vault, story, path: actual });
        }
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'release story route failed');
    }
  },
}];
