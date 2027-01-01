import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { releaseGateCutoverPath } from '../../../graph-runner/release-gate-cutover-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-99B329310A13E173C812F91D-PROOF',
  title: 'Npm publish gates docs landing',
  async run(ctx) {
    for (const outcome of ['fail', 'error', 'ok'] as const) {
      const root = join(ctx.universeRoot, outcome);
      mkdirSync(root, { recursive: true });
      const unrelated = join(root, 'unrelated-pr.txt');
      writeFileSync(unrelated, 'unrelated change\n');
      const calls: string[] = [];
      const state = await runGraph(resolve('graphs/release/release-loop.yaml'), {
        quiet: true, pinChildUniverse: true,
        input: { version: '9.9.9', previousVersion: '0.2.3', branchCut: true, cutSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', candidatePath: 'fixture:release-graph' },
        deps: { root, runBash: async (_command, options) => {
          const context = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { graphId: string; nodeId: string; input: Record<string, unknown> };
          const node = context.nodeId;
          calls.push(`${context.graphId}:${node}`);
          if (node === 'pending') return { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy', verdict: 'legacy', reason: 'prep-body-pending', receiptPath: '' }), stderr: '' };
          const result = node === 'npm-publish' ? outcome : node === 'gate-cutover-switch' ? releaseGateCutoverPath(context.input) : 'ok';
          return { exitCode: node === 'npm-publish' && outcome !== 'ok' ? 1 : 0, stdout: JSON.stringify({ outcome: result, verdict: result, summary: 'fixture', cutoff: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }) + '\n', stderr: '' };
        } },
      });
      const npmRan = calls.includes('release-loop:npm-publish');
      const docsRan = calls.includes('release-loop:docs-land');
      ctx.recorder.event('publish-result', { outcome, status: state.status, path: state.path, calls });
      assert.equal(npmRan, true, `${outcome}: npm must run; path=${state.path.join(',')}`);
      assert.equal(docsRan, outcome === 'ok', `${outcome}: only successful publication may land docs`);
      if (outcome !== 'ok') assert.equal(state.status, 'failed');
      assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated change\n');
    }
    return { ok: true };
  },
}];
