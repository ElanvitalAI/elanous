import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { main as versionNodeMain } from '../../../../scripts/release-loop/version-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CLEAR-SUITE-3923547A33C4-PROOF',
    title: 'Verify gate-image-prebuild refuses explicit CLI --cut-commit and accepts pinned ELANOUS_GRAPH_CONTEXT.input.cutCommit',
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
        // C1: a different branch result must not mask the pinned graph input.
        const cutBranchCommit = 'b'.repeat(40);
        process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({
          runId: `clear-suite-conflict-${ctx.seed}`,
          input: { version: '0.3.6', gateExecutor: 'pod', gateImagePin: 'cut-commit', gatePodPool: 'pool-a@aws1:1', cutCommit: pinnedCommit },
          outputs: { 'cut-branch': { outcome: 'ok', commit: cutBranchCommit } },
        });
        // E1: the closest wrong input is the explicit CLI flag even with a valid pin.
        const wrong = versionNodeMain(['gate-image-prebuild', '--version', '0.3.6', '--cut-commit', cliCommit, '--dry-run'], ctx.universeRoot, {});
        assert.equal(wrong.outcome, 'error', `E1 explicit --cut-commit must be rejected: expected error, observed ${wrong.outcome}`);
        assert.ok(wrong.error?.includes('--cut-commit'), `E1 refusal must identify --cut-commit: expected flag in error, observed ${String(wrong.error)}`);

        // U1: drive the shipped CLI, not another implementation of its selection logic.
        const cli = spawnSync(process.execPath, [resolve(import.meta.dir, '../../../../scripts/release-loop/version-node.ts'), 'gate-image-prebuild', '--version', '0.3.6', '--dry-run', '--json'], {
          cwd: ctx.universeRoot, encoding: 'utf8', timeout: 30_000,
          env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
        });
        assert.equal(cli.status, 0, `U1 CLI must succeed: expected exit 0, observed ${cli.status}, stderr ${cli.stderr}`);
        const cliResult = JSON.parse(cli.stdout) as { outcome?: string; commit?: string; skipped?: string };
        assert.equal(cliResult.commit, pinnedCommit, `U1 CLI must select the pinned input: expected ${pinnedCommit}, observed ${String(cliResult.commit)}`);
        assert.equal(cliResult.outcome, 'ok', `U1 CLI outcome: expected ok, observed ${String(cliResult.outcome)}`);
        assert.equal(cliResult.skipped, 'dry-run', `U1 CLI path: expected dry-run, observed ${String(cliResult.skipped)}`);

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
        assert.equal(accepted.commit, pinnedCommit, `C1 prebuild must use the pinned graph input: expected ${pinnedCommit}, observed ${String(accepted.commit)}`);
        assert.equal(accepted.outcome, 'ok');
        assert.equal(accepted.commit, pinnedCommit);
        assert.deepEqual(prebuildCalls, [pinnedCommit]);

        ctx.recorder.event('clear-suite.verified', { scene: ctx.scenarioId, refusedError: refused.error, pinnedCommit });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure(msg, 'gate-image-prebuild --cut-commit refusal check failed');
      } finally {
        if (previous === undefined) delete process.env.ELANOUS_GRAPH_CONTEXT;
        else process.env.ELANOUS_GRAPH_CONTEXT = previous;
      }
    },
  },
];
