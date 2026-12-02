import { describe, expect, test } from 'bun:test';
import { evaluateHarnessEntryStage } from '../../harness/harness-cli-command.js';
import type { StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import {
  loadSiStageEntryPolicy,
  parseSiStageEntryPolicy,
  runEntryStage,
} from './entry.js';

const dummyContext = {} as StageContext;
const dummyPrior = {} as StagePrior;

describe('SI-STAGE-ENTRY (W4 4a)', () => {
  test('loads declarative YAML policy and rejects malformed policy objects', () => {
    const policy = loadSiStageEntryPolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedSubstrates).toEqual(['local', 'pod']);
    expect(policy.missingPodCredentialsExit).toBe('needs-human');
    expect(() => parseSiStageEntryPolicy(null)).toThrow();
    expect(() => parseSiStageEntryPolicy({ version: 1 })).toThrow();
  });

  test('--substrate pod without credentials fails closed to needs-human', async () => {
    const out = await evaluateHarnessEntryStage(
      {
        goal: 'implement feature X',
        substrate: 'pod',
        podPool: 'default-pool',
        env: {},
      },
      dummyContext,
      dummyPrior,
    );

    expect(out.exit).toBe('needs-human');
    expect(out.outcome).toBe('pod-credentials-missing');
    expect(out.result.accepted).toBe(false);
    expect(out.result.reasonCode).toBe('pod-credentials-missing');
    expect(out.result.missingRequirements.length !== 0).toBe(true);
  });

  test('--substrate pod with valid cluster and provider credentials succeeds cleanly', async () => {
    const out = await runEntryStage({
      ask: {
        goal: 'implement feature X',
        substrate: 'pod',
        podPool: 'pool-a',
        env: { KUBECONFIG: '/tmp/kube-test', OPENAI_API_KEY: 'sk-test-placeholder' },
      },
      context: dummyContext,
      prior: dummyPrior,
    });

    expect(out.exit).toBe('done');
    expect(out.outcome).toBe('ready-pod');
    expect(out.result.accepted).toBe(true);
    expect(out.result.pool).toBe('pool-a');
    expect(out.result.missingRequirements).toEqual([]);
  });

  test('--substrate local passes without pod credentials and empty goal fails closed', async () => {
    const localOut = await evaluateHarnessEntryStage(
      { goal: 'run local goal', substrate: 'local', env: {} },
      dummyContext,
      dummyPrior,
    );
    expect(localOut.exit).toBe('done');
    expect(localOut.outcome).toBe('ready-local');
    expect(localOut.result.accepted).toBe(true);

    const emptyOut = await evaluateHarnessEntryStage(
      { goal: '   ', substrate: 'local', env: {} },
      dummyContext,
      dummyPrior,
    );
    expect(emptyOut.exit).toBe('failed');
    expect(emptyOut.outcome).toBe('empty-goal');
    expect(emptyOut.result.accepted).toBe(false);
  });
});
