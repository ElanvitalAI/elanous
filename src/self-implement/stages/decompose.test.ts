import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SelfDevDecomposition } from '../../self-dev/decompose.js';
import type { StageContext } from './context.js';
import type { StagePrior } from './envelope.js';
import {
  computeDecomposeLaunchKey,
  createDecomposeStage,
  createFileDecomposeLaunchLedger,
  createMemoryDecomposeLaunchLedger,
  loadGoalDecomposeStagePolicy,
  parseGoalDecomposeStagePolicy,
  runDecomposeStage,
} from './decompose.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function fakeContext(runId: string): StageContext {
  return {
    identity: { runId, source: 'explicit' },
  } as unknown as StageContext;
}

const EMPTY_PRIOR = {} as StagePrior;

function threePieceDecomposition(): SelfDevDecomposition {
  const goals = [
    { id: 'piece-a', feature: 'Implement piece A' },
    { id: 'piece-b', feature: 'Implement piece B' },
    { id: 'piece-c', feature: 'Implement piece C' },
  ];
  return {
    goals,
    decomposition: {
      recommendedMaxTasks: goals.length,
      actualTaskCount: goals.length,
      truncatedAtHardMax: false,
      exceededRecommendedMax: false,
      outcome: 'decomposed',
    },
  };
}

describe('GOAL-DECOMPOSE-STAGE (W1 1c)', () => {
  test('loads declarative YAML policy and validates fields', () => {
    const policy = loadGoalDecomposeStagePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(Number.isInteger(policy.maxPieces)).toBe(true);
    expect(Number.isInteger(policy.minPiecesForFanout)).toBe(true);
    expect(() => parseGoalDecomposeStagePolicy(null)).toThrow();
    expect(() => parseGoalDecomposeStagePolicy({})).toThrow();
  });

  test('pieces 3 -> launches 3 children; re-running with same parentRunId stays at 3 children via idempotent launchKey', async () => {
    const launchedCalls: Array<{ launchKey: string; goalId: string }> = [];
    let seq = 0;
    const ledger = createMemoryDecomposeLaunchLedger();

    const stage = createDecomposeStage({
      decompose: async () => threePieceDecomposition(),
      ledger,
      launchChild: ({ launchKey, goal }) => {
        seq += 1;
        launchedCalls.push({ launchKey, goalId: goal.id ?? '' });
        return { childRunId: `child-run-${seq}` };
      },
    });

    const input = {
      ask: { feature: 'Build three modular stages' },
      context: fakeContext('parent-run-1c'),
      prior: EMPTY_PRIOR,
    };

    const first = await stage(input);
    expect(first.exit).toBe('done');
    expect(first.outcome).toBe('done');
    expect(first.result.pieceCount).toBe(3);
    expect(first.result.launchedCount).toBe(3);
    expect(first.result.reusedCount).toBe(0);
    expect(first.result.totalChildren).toBe(3);
    expect(first.result.children.every((c) => !c.reused)).toBe(true);
    expect(launchedCalls).toHaveLength(3);

    // Second execution with same parent run & same 3 pieces -> 0 new launches, total still 3
    const second = await stage(input);
    expect(second.exit).toBe('done');
    expect(second.result.pieceCount).toBe(3);
    expect(second.result.launchedCount).toBe(0);
    expect(second.result.reusedCount).toBe(3);
    expect(second.result.totalChildren).toBe(3);
    expect(second.result.children.every((c) => c.reused)).toBe(true);
    expect(second.result.children.map((c) => c.childRunId)).toEqual(
      first.result.children.map((c) => c.childRunId),
    );
    expect(launchedCalls).toHaveLength(3);
  });

  test('file-backed launch ledger preserves idempotency across separate stage instances', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'goal-decompose-ledger-'));
    temps.push(dir);
    const ledgerPath = join(dir, 'launch-ledger.json');
    let launches = 0;

    const makeStage = () =>
      createDecomposeStage({
        decompose: async () => threePieceDecomposition(),
        ledger: createFileDecomposeLaunchLedger(ledgerPath),
        launchChild: ({ index }) => {
          launches += 1;
          return { childRunId: `disk-child-${index + 1}` };
        },
      });

    const run1 = await makeStage()({
      ask: { feature: 'Persistent fanout' },
      context: fakeContext('parent-disk-1'),
      prior: EMPTY_PRIOR,
    });
    const run2 = await makeStage()({
      ask: { feature: 'Persistent fanout' },
      context: fakeContext('parent-disk-1'),
      prior: EMPTY_PRIOR,
    });

    expect(run1.result.launchedCount).toBe(3);
    expect(run2.result.launchedCount).toBe(0);
    expect(run2.result.reusedCount).toBe(3);
    expect(run2.result.totalChildren).toBe(3);
    expect(launches).toBe(3);
  });

  test('fails closed on empty feature, decompose error, or zero pieces, and computes deterministic launchKey', async () => {
    const k1 = computeDecomposeLaunchKey({ parentRunId: 'p1', index: 0, goal: { id: 'a', feature: 'do A' } });
    const k2 = computeDecomposeLaunchKey({ parentRunId: 'p1', index: 0, goal: { id: 'a', feature: 'do A' } });
    const k3 = computeDecomposeLaunchKey({ parentRunId: 'p2', index: 0, goal: { id: 'a', feature: 'do A' } });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);

    const emptyRes = await runDecomposeStage({
      ask: { feature: '  ' },
      context: fakeContext('p-empty'),
      prior: EMPTY_PRIOR,
    });
    expect(emptyRes.exit).toBe('failed');
    expect(emptyRes.outcome).toBe('invalid-feature');

    const zeroRes = await runDecomposeStage(
      { ask: { feature: 'Nothing to split' }, context: fakeContext('p-zero'), prior: EMPTY_PRIOR },
      {
        decompose: async () => ({
          goals: [],
          decomposition: {
            recommendedMaxTasks: 0,
            actualTaskCount: 0,
            truncatedAtHardMax: false,
            exceededRecommendedMax: false,
            outcome: 'single-no-subtasks',
          },
        }),
      },
    );
    expect(zeroRes.exit).toBe('needs-human');
    expect(zeroRes.outcome).toBe('no-pieces');

    const errRes = await runDecomposeStage(
      { ask: { feature: 'Exploding decomposer' }, context: fakeContext('p-err'), prior: EMPTY_PRIOR },
      { decompose: async () => { throw new Error('boom'); } },
    );
    expect(errRes.exit).toBe('failed');
    expect(errRes.outcome).toBe('decompose-failed');
  });
});
