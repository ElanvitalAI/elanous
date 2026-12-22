// CLEAR-SUITE-3923547A33C4 — Verify gate-image-prebuild refuses explicit CLI --cut-commit
import assert from 'node:assert/strict';
import { main as versionNodeMain } from '../../../../scripts/release-loop/version-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLEAR-SUITE-3923547A33C4',
    title: 'Verify gate-image-prebuild refuses explicit CLI --cut-commit',
    async run(ctx) {
      const previous = process.env.ELANOUS_GRAPH_CONTEXT;
      const pinnedCommit = 'c'.repeat(40);
      const cliCommit = 'a'.repeat(40);
      try {
        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({
          runId: `clear-suite-refused-${ctx.seed}`,
          input: { version: '0.3.6', gateExecutor: 'pod', gateImagePin: 'cut-commit', gatePodPool: 'pool-a@aws1:1' },
          outputs: { 'cut-branch': { outcome: 'ok', commit: pinnedCommit } },
        });
        const refused = versionNodeMain(
          ['gate-image-prebuild', '--version', '0.3.6', '--cut-commit', cliCommit],
          ctx.universeRoot,
          {},
        );
        assert.equal(refused.outcome, 'error');
        assert.equal(refused.kind, 'release');
        assert.equal(refused.version, '0.3.6');
        assert.equal(refused.commit, null);
        assert.ok(
          typeof refused.error === 'string' && refused.error.includes('gate-image-prebuild') && refused.error.includes('--cut-commit'),
          `unexpected error: ${String(refused.error)}`,
        );

        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({
          runId: `clear-suite-pinned-${ctx.seed}`,
          input: { version: '0.3.6', gateExecutor: 'pod', gateImagePin: 'cut-commit', gatePodPool: 'pool-a@aws1:1', cutCommit: pinnedCommit },
          outputs: { 'cut-branch': { outcome: 'ok', commit: pinnedCommit } },
        });
        const prebuildCalls: string[] = [];
        const accepted = versionNodeMain(
          ['gate-image-prebuild', '--version', '0.3.6'],
          ctx.universeRoot,
          {
            prebuildGateImage: (input) => {
              prebuildCalls.push(input.commit);
              return { outcome: 'built', runId: input.runId, cutCommit: input.commit, digest: `sha256:${'d'.repeat(64)}`, eligiblePools: ['pool-a'] };
            },
          },
        );
        assert.equal(accepted.outcome, 'ok');
        assert.equal(accepted.commit, pinnedCommit);
        assert.deepEqual(prebuildCalls, [pinnedCommit]);

        ctx.recorder.event('clear-suite.verified', { scene: ctx.scenarioId, refusedError: refused.error, pinnedCommit });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure('gate-image-prebuild --cut-commit refusal check failed', msg);
      } finally {
        if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
        else process.env.ELANOUS_GRAPH_CONTEXT = previous;
      }
    },
  },
];
