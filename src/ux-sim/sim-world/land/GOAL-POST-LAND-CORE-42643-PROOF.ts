// GOAL-POST-LAND-CORE-42643-PROOF — Usage command exit 1 with rows is accepted as valid measurement in patrol-run and dev-cli
import assert from 'node:assert/strict';
import { credentialsFromUsageCommand } from '../../../res-policy/patrol-run.js';
import {
  grokQuotaFromUsageJson,
  grokWeeklyUsedPctFromUsageJson,
  readGrokQuotaForLaunch,
  readGrokWeeklyUsedPctForLaunch,
  readLaunchUsageJsonOutput,
  rebalanceGrokChildForLaunch,
  warnParentLlmQuota,
} from '../../../self-dev/dev-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PATROL_USAGE_STDOUT = JSON.stringify({
  rows: [
    {
      provider: 'codex',
      credits: { status: 'ok', usedPercent: 87 },
      resetCredits: { status: 'expiring-soon', expiresAt: '2030-01-01T00:00:00Z' },
    },
    {
      provider: 'grok',
      credits: { status: 'ok', usedPercent: 24 },
    },
  ],
});

const EXPECTED_PATROL_CREDENTIALS = [
  { provider: 'codex', account: 'default', usedPercent: 87, expiresAt: '2030-01-01T00:00:00Z' },
  { provider: 'grok', account: 'default', usedPercent: 24, expiresAt: null },
];

const LAUNCH_USAGE_STDOUT = JSON.stringify({
  rows: [
    {
      provider: 'grok',
      credits: {
        status: 'ok',
        periodType: 'USAGE_PERIOD_TYPE_WEEKLY',
        usedPercent: 85,
      },
    },
  ],
  accountCounts: {},
});

const EXHAUSTED_LAUNCH_USAGE_STDOUT = JSON.stringify({
  rows: [
    {
      provider: 'grok',
      credits: {
        status: 'ok',
        periodType: 'USAGE_PERIOD_TYPE_WEEKLY',
        usedPercent: 100,
      },
    },
  ],
  accountCounts: {},
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-42643-PROOF',
    title: 'Usage command exit 1 with rows is accepted as valid measurement in patrol-run and dev-cli',
    async run(ctx) {
      try {
        // 1. patrol-run: credentialsFromUsageCommand
        assert.deepEqual(
          credentialsFromUsageCommand({ status: 0, signal: null, stdout: PATROL_USAGE_STDOUT }),
          EXPECTED_PATROL_CREDENTIALS,
        );
        assert.deepEqual(
          credentialsFromUsageCommand({ status: 1, signal: null, stdout: PATROL_USAGE_STDOUT }),
          EXPECTED_PATROL_CREDENTIALS,
        );

        assert.throws(() => credentialsFromUsageCommand({ status: 1, signal: null, stdout: 'not JSON' }));
        assert.throws(() => credentialsFromUsageCommand({ status: 1, signal: null, stdout: '{}' }));
        assert.throws(() => credentialsFromUsageCommand({ status: 2, signal: null, stdout: PATROL_USAGE_STDOUT }));
        assert.throws(() => credentialsFromUsageCommand({ status: null, signal: 'SIGTERM', stdout: PATROL_USAGE_STDOUT }));
        assert.throws(() => credentialsFromUsageCommand({ status: 1, signal: 'SIGTERM', stdout: PATROL_USAGE_STDOUT }));
        assert.throws(() => credentialsFromUsageCommand({ status: null, signal: null, stdout: PATROL_USAGE_STDOUT }));
        assert.throws(() => credentialsFromUsageCommand({ status: 0, signal: null, stdout: 'not JSON' }));
        assert.throws(() => credentialsFromUsageCommand({ status: 0, signal: null, stdout: '{}' }));

        ctx.recorder.event('patrol-usage-command', {
          status0WithRows: 'accepted',
          status1WithRows: 'accepted',
          invalidRejected: 8,
        });

        // 2. dev-cli: readLaunchUsageJsonOutput + launch callers
        const out0 = readLaunchUsageJsonOutput({ status: 0, signal: null, stdout: LAUNCH_USAGE_STDOUT });
        assert.equal(out0, LAUNCH_USAGE_STDOUT);
        assert.equal(grokWeeklyUsedPctFromUsageJson(out0!), 85);
        assert.equal(grokQuotaFromUsageJson(out0!), 'usable');

        const runStatus1 = () => readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: LAUNCH_USAGE_STDOUT });
        const out1 = runStatus1();
        assert.equal(out1, LAUNCH_USAGE_STDOUT);
        assert.equal(readGrokWeeklyUsedPctForLaunch(runStatus1), 85);
        assert.equal(
          readGrokQuotaForLaunch({ readCached: () => 'unknown', runUsage: runStatus1 }),
          'usable',
        );

        const launchWrites: string[] = [];
        const rebalanced = rebalanceGrokChildForLaunch(
          { provider: 'grok', model: 'grok-4', source: 'flag' },
          80,
          readGrokWeeklyUsedPctForLaunch(runStatus1),
          undefined,
          { write: (line) => launchWrites.push(line) },
        );
        assert.equal(rebalanced.provider, 'openai-codex');

        const unmeasuredWrites: string[] = [];
        const unmeasured = rebalanceGrokChildForLaunch(
          { provider: 'grok', model: 'grok-4', source: 'flag' },
          80,
          readGrokWeeklyUsedPctForLaunch(() =>
            readLaunchUsageJsonOutput({ status: 2, signal: null, stdout: LAUNCH_USAGE_STDOUT }),
          ),
          undefined,
          { write: (line) => unmeasuredWrites.push(line) },
        );
        assert.equal(unmeasured.provider, 'grok');
        assert.ok(unmeasuredWrites.some((line) => line.includes('측정 불가')));

        const warnWrites: string[] = [];
        const warned = warnParentLlmQuota(
          'grok',
          () =>
            readGrokQuotaForLaunch({
              readCached: () => 'unknown',
              runUsage: () =>
                readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: EXHAUSTED_LAUNCH_USAGE_STDOUT }),
            }),
          (line) => warnWrites.push(line),
        );
        assert.equal(warned, true);
        assert.equal(warnWrites.length, 1);

        const notWarned = warnParentLlmQuota(
          'grok',
          () =>
            readGrokQuotaForLaunch({
              readCached: () => 'unknown',
              runUsage: () =>
                readLaunchUsageJsonOutput({ status: 2, signal: null, stdout: EXHAUSTED_LAUNCH_USAGE_STDOUT }),
            }),
          () => {},
        );
        assert.equal(notWarned, false);

        assert.equal(readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: 'not json\n' }), null);
        assert.equal(readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: '' }), null);
        assert.equal(
          readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: JSON.stringify({ error: 'failed' }) }),
          null,
        );
        assert.equal(
          readLaunchUsageJsonOutput({ status: 1, signal: null, stdout: JSON.stringify({ rows: 'invalid' }) }),
          null,
        );
        assert.equal(readLaunchUsageJsonOutput({ status: 2, signal: null, stdout: LAUNCH_USAGE_STDOUT }), null);
        assert.equal(
          readLaunchUsageJsonOutput({ status: null, signal: 'SIGTERM', stdout: LAUNCH_USAGE_STDOUT }),
          null,
        );
        assert.equal(readLaunchUsageJsonOutput({ status: null, signal: null, stdout: '' }), null);

        ctx.recorder.event('dev-cli-launch-usage', {
          status0WithRows: 'accepted',
          status1WithRows: 'accepted',
          rebalancedOnStatus1: true,
          warnedOnStatus1Exhausted: true,
          invalidRejected: 7,
        });

        return { ok: true };
      } catch (error) {
        return simWorldFailure('42643 proof failed', String(error));
      }
    },
  },
];
