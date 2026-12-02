import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeHealRecoverStage, type FailureEvent } from '../heal-intake.js';
import type { StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import {
  loadSiStageRecoverPolicy,
  parseSiStageRecoverPolicy,
  runRecoverStage,
} from './recover.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const dummyContext = {} as StageContext;
const dummyPrior = {} as StagePrior;

function makeFailureEvent(ref: string): FailureEvent {
  return {
    source: 'harness-run',
    kind: 'gate-failed',
    ref,
    summary: `failure for ${ref}`,
    at: new Date().toISOString(),
  };
}

describe('SI-STAGE-RECOVER (W4 4d)', () => {
  test('loads declarative YAML policy and rejects malformed policy inputs', () => {
    const policy = loadSiStageRecoverPolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedFailureSources).toContain('harness-run');
    expect(policy.exhaustedExit).toBe('needs-human');
    expect(() => parseSiStageRecoverPolicy(null)).toThrow();
    expect(() => parseSiStageRecoverPolicy({ version: 1 })).toThrow();
  });

  test('records, relaunches once, and folds duplicate failure events cleanly', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'si-recover-fold-'));
    temps.push(stateRoot);
    let relaunches = 0;

    const first = await executeHealRecoverStage(
      {
        event: makeFailureEvent('cell:DEMO-1'),
        stateRoot,
        env: {},
        relaunch: () => {
          relaunches += 1;
          return { ok: true, runId: 'relaunch-run-1' };
        },
      },
      dummyContext,
      dummyPrior,
    );
    expect(first.exit).toBe('done');
    expect(first.outcome).toBe('recovered-relaunched');
    expect(first.result.relaunchRunId).toBe('relaunch-run-1');
    expect(relaunches).toBe(1);

    const dup = await executeHealRecoverStage(
      {
        event: makeFailureEvent('cell:DEMO-1'),
        stateRoot,
        env: {},
        relaunch: () => {
          relaunches += 1;
          return { ok: true, runId: 'should-not-run' };
        },
      },
      dummyContext,
      dummyPrior,
    );
    expect(dup.exit).toBe('done');
    expect(dup.outcome).toBe('folded-duplicate');
    expect(dup.result.folded).toBe(true);
    expect(relaunches).toBe(1);
  });

  test('defers inside Pod and escalates to needs-human when relaunch cap is exhausted', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'si-recover-cap-'));
    temps.push(stateRoot);
    const policy = loadSiStageRecoverPolicy();

    const inPod = await runRecoverStage({
      ask: {
        event: makeFailureEvent('cell:POD-1'),
        stateRoot,
        env: { ELANOUS_POD_NAME: 'pod-worker-a' },
        policy,
      },
      context: dummyContext,
      prior: dummyPrior,
    });
    expect(inPod.exit).toBe('done');
    expect(inPod.outcome).toBe('deferred-in-pod');
    expect(inPod.result.relaunchTriggered).toBe(false);

    const exhausted = await runRecoverStage({
      ask: {
        event: makeFailureEvent('cell:CAP-1'),
        stateRoot,
        attemptCount: policy.maxRelaunchAttempts,
        env: {},
        policy,
      },
      context: dummyContext,
      prior: dummyPrior,
    });
    expect(exhausted.exit).toBe('needs-human');
    expect(exhausted.outcome).toBe('recovery-budget-exhausted');
    expect(exhausted.result.action).toBe('needs-human');
  });
});
