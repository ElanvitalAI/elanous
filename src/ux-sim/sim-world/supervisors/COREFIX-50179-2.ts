// COREFIX-50179-2 — Finding 2: overall process timeout budget & partial completion preservation on remoting timeout/failure
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeRolloutProcessTimeoutMs, deployElanousRollout, type RolloutTarget } from '../../../office/elanous-rollout.js';
import { createSignedFeedFixture } from '../elan-organ/rollout-ps-boundary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-50179-2',
    title: 'Multi-batch rollout preserves partial completions when remoting process times out or fails',
    async run(ctx) {
      const feed = createSignedFeedFixture(ctx.universeRoot);
      const targets: readonly RolloutTarget[] = [
        { id: 'pc-1', host: '10.30.0.101' },
        { id: 'pc-2', host: '10.30.0.102' },
        { id: 'pc-3', host: '10.30.0.103' },
        { id: 'pc-4', host: '10.30.0.104' },
      ];

      const report = await deployElanousRollout({
        targets,
        stagingDir: join(ctx.universeRoot, 'staging'),
        expectedPublisher: feed.publisher,
        trustedKeys: [{ kid: feed.kid, spki: feed.spki }],
        throttleLimit: 2,
        operationTimeoutMs: 5000,
        fetch: feed.feedFetch,
        verifySignature: async (stagedPath, expectedPub) => {
          const ok = readFileSync(stagedPath, 'utf8').includes(`::SIG::${expectedPub}`);
          return ok ? { valid: true, publisher: expectedPub, timestamped: true } : { valid: false, reason: 'invalid' };
        },
        // External remoting boundary: batch 1 completes and emits NDJSON, then batch 2 times out.
        runPowerShell: async () => {
          const partialStdout = [
            JSON.stringify({
              targetId: 'pc-1', host: '10.30.0.101', status: 'succeeded', stage: 'complete',
              reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version,
            }),
            JSON.stringify({
              targetId: 'pc-2', host: '10.30.0.102', status: 'succeeded', stage: 'complete',
              reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version,
            }),
            '{"targetId":"pc-3","host":"10.30.0.103"', // truncated line mid-timeout must be ignored safely
          ].join('\n');
          throw Object.assign(new Error('Command timed out'), { killed: true, stdout: partialStdout });
        },
      });

      assert.ok(
        computeRolloutProcessTimeoutMs(4, 2, 5000) > 5000,
        'overall process timeout budget must exceed per-operation timeout for sequential batches',
      );
      assert.equal(report.status, 'partial', `expected partial status, got ${report.status}`);
      assert.equal(report.reason, 'remoting-process-failed');
      assert.deepEqual(report.counts, { total: 4, succeeded: 2, unreachable: 0, failed: 2 });
      assert.deepEqual(report.targets, [
        { id: 'pc-1', host: '10.30.0.101', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version },
        { id: 'pc-2', host: '10.30.0.102', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version },
        { id: 'pc-3', host: '10.30.0.103', status: 'failed', stage: 'connect', reason: 'remoting-process-failed', exitCode: null, verifiedBeforeExecution: false },
        { id: 'pc-4', host: '10.30.0.104', status: 'failed', stage: 'connect', reason: 'remoting-process-failed', exitCode: null, verifiedBeforeExecution: false },
      ]);

      ctx.recorder.event('office.rollout.partial_preserved', { counts: report.counts });
      return { ok: true };
    },
  },
];
