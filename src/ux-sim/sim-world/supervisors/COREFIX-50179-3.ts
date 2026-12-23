// COREFIX-50179-3 — Finding 3: execute real win-rollout-fanout.ps1 with external remoting boundaries replaced
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deployElanousRollout, type RolloutTarget } from '../../../office/elanous-rollout.js';
import { createPwshRemotingBoundary, createSignedFeedFixture } from '../elan-organ/rollout-ps-boundary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COREFIX-50179-3',
    title: 'Real win-rollout-fanout.ps1 executes end-to-end and produces per-target completion output',
    async run(ctx) {
      const feed = createSignedFeedFixture(ctx.universeRoot);
      const devicesRoot = join(ctx.universeRoot, 'devices');
      const targets: readonly RolloutTarget[] = [
        { id: 'pc-1', host: '10.30.0.101' },
        { id: 'pc-2', host: '10.30.0.102' },
        { id: 'pc-3', host: '10.30.0.103' },
        { id: 'pc-4', host: '10.30.0.104' },
      ];

      let capturedArgs: string[] = [];
      const report = await deployElanousRollout({
        targets,
        stagingDir: join(ctx.universeRoot, 'staging'),
        expectedPublisher: feed.publisher,
        trustedKeys: [{ kid: feed.kid, spki: feed.spki }],
        transport: 'kerberos',
        configurationName: 'Elanous.SubCaptain',
        throttleLimit: 2,
        env: { ...process.env, SYSTEMROOT: 'C:\\Windows' },
        fetch: feed.feedFetch,
        verifySignature: async (stagedPath, expectedPub) => {
          const ok = readFileSync(stagedPath, 'utf8').includes(`::SIG::${expectedPub}`);
          return ok ? { valid: true, publisher: expectedPub, timestamped: true } : { valid: false, reason: 'invalid' };
        },
        runPowerShell: createPwshRemotingBoundary({
          workDir: join(ctx.universeRoot, 'ps-boundary'),
          devicesRoot,
          targets,
          unreachableIds: ['pc-3'],
          failInstallIds: ['pc-4'],
          expectedSha256: feed.expectedSha256,
          expectedVersion: feed.version,
          onCapturedArgs: (args) => {
            capturedArgs = args;
          },
        }),
      });

      assert.ok(capturedArgs.some((a) => a.endsWith('win-rollout-fanout.ps1')));
      assert.equal(report.status, 'partial', `expected partial, got ${report.status} (${report.reason})`);
      assert.deepEqual(report.counts, { total: 4, succeeded: 2, unreachable: 1, failed: 1 });
      assert.deepEqual(report.targets, [
        { id: 'pc-1', host: '10.30.0.101', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version },
        { id: 'pc-2', host: '10.30.0.102', status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version },
        { id: 'pc-3', host: '10.30.0.103', status: 'unreachable', stage: 'connect', reason: 'winrm-unreachable', exitCode: null, verifiedBeforeExecution: false },
        { id: 'pc-4', host: '10.30.0.104', status: 'failed', stage: 'install', reason: 'installer-exit-nonzero', exitCode: 1603, verifiedBeforeExecution: true },
      ]);
      assert.equal(existsSync(join(devicesRoot, 'pc-1', 'installed.json')), true);
      assert.equal(existsSync(join(devicesRoot, 'pc-2', 'installed.json')), true);
      assert.equal(existsSync(join(devicesRoot, 'pc-3', 'installed.json')), false);
      assert.equal(existsSync(join(devicesRoot, 'pc-4', 'failed.json')), true);

      ctx.recorder.event('office.rollout.ps1_executed', { counts: report.counts });
      return { ok: true };
    },
  },
];
