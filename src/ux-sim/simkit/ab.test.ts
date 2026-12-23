import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateDecisionNode } from '../../graph-runner/decision-node.js';
import { compareSides } from './ab.js';
import { loadSimKitPolicy } from './policy.js';
import { readSceneMetrics, type SimKitReceipt } from './receipt.js';

const side = (metrics: Record<string, number>): SimKitReceipt => ({
  runs: [{ scene: 'S', seed: 1, ok: true, metrics: { hints: 0 } }],
  totals: { runs: 1, pass: 1, failures: 0, wallMs: 100, metrics },
} as unknown as SimKitReceipt);

test('comparison refuses unmatched or empty scene and seed coverage', () => {
  const policy = loadSimKitPolicy();
  const a = side({});
  const b = { ...side({}), runs: [{ ...side({}).runs[0]!, seed: 2 }] };
  expect(() => compareSides(a, b, policy.ab)).toThrow(/coverage/);
  const empty = { ...a, runs: [], totals: { ...a.totals, runs: 0, pass: 0 } };
  expect(() => compareSides(empty, empty, policy.ab)).toThrow(/coverage/);
});

test('joint design metrics are compared; one-sided metrics are absent and existing axes survive', async () => {
  const policy = loadSimKitPolicy();
  mkdirSync('.elanous-test', { recursive: true });
  const dir = mkdtempSync('.elanous-test/ab-events-');
  let axes: ReturnType<typeof compareSides>;
  try {
    const aDir = join(dir, 'a'); const bDir = join(dir, 'b');
    mkdirSync(aDir); mkdirSync(bDir);
    writeFileSync(join(aDir, 'events.jsonl'), JSON.stringify({ kind: 'simkit.metric', data: { contrastFailures: 2, touchTargetFailures: 3, costUsd: 2, timeMs: 100 } }));
    writeFileSync(join(bDir, 'events.jsonl'), JSON.stringify({ kind: 'simkit.metric', data: { contrastFailures: 1, overflowCount: 4, costUsd: 2, timeMs: 100 } }));
    axes = compareSides(side(readSceneMetrics(aDir)), side(readSceneMetrics(bDir)), policy.ab);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(axes.input).toEqual({
    completion_a: 1, completion_b: 1, completion_delta: 0, hint_free_delta: 0,
    time_ratio: 1, time_axis: 0, time_from_metric: 1,
    cost_ratio: 1, cost_axis: 0, cost_over_cap: 0,
    contrast_failures_delta: -1, b_new_failures: 0,
  });
  expect((await evaluateDecisionNode({ spec: policy.ab.decision, input: axes.input })).choice).toBe('b-better');
});

test('each jointly reported design count controls the policy in both directions, including zero', async () => {
  const policy = loadSimKitPolicy();
  for (const [metric, axis] of [
    ['contrastFailures', 'contrast_failures_delta'],
    ['touchTargetFailures', 'touch_target_failures_delta'],
    ['overflowCount', 'overflow_count_delta'],
    ['clickCount', 'click_count_delta'],
  ] as const) {
    const improve = compareSides(side({ [metric]: 1 }), side({ [metric]: 0 }), policy.ab).input;
    const worsen = compareSides(side({ [metric]: 0 }), side({ [metric]: 1 }), policy.ab).input;
    expect(improve[axis]).toBe(-1);
    expect(worsen[axis]).toBe(1);
    expect((await evaluateDecisionNode({ spec: policy.ab.decision, input: improve })).choice).toBe('b-better');
    expect((await evaluateDecisionNode({ spec: policy.ab.decision, input: worsen })).choice).toBe('b-regressed');
    expect(compareSides(side({ [metric]: 1 }), side({}), policy.ab).input[axis]).toBeUndefined();
    expect(compareSides(side({}), side({ [metric]: 1 }), policy.ab).input[axis]).toBeUndefined();
  }
});

test('a design regression outranks a design improvement, and a new scene failure outranks both', async () => {
  const policy = loadSimKitPolicy();
  const decide = async (a: Record<string, number>, b: Record<string, number>) =>
    (await evaluateDecisionNode({ spec: policy.ab.decision, input: compareSides(side(a), side(b), policy.ab).input })).choice;
  // contrast fixed in B → b-better
  expect(await decide({ contrastFailures: 2, touchTargetFailures: 0 }, { contrastFailures: 0, touchTargetFailures: 0 })).toBe('b-better');
  // contrast fixed but a touch target shrunk under 44px → b-regressed
  expect(await decide({ contrastFailures: 2, touchTargetFailures: 0 }, { contrastFailures: 0, touchTargetFailures: 1 })).toBe('b-regressed');
  // same design on both sides → tie
  expect(await decide({ contrastFailures: 1, touchTargetFailures: 1, overflowCount: 0, clickCount: 3 }, { contrastFailures: 1, touchTargetFailures: 1, overflowCount: 0, clickCount: 3 })).toBe('tie');
  // better contrast, but B fails a scene A passed → b_new_failures rule first
  const a = side({ contrastFailures: 2 });
  const b = { runs: [{ scene: 'S', seed: 1, ok: false, metrics: { hints: 0 } }], totals: { runs: 1, pass: 0, failures: 1, wallMs: 100, metrics: { contrastFailures: 0 } } } as unknown as SimKitReceipt;
  const input = compareSides(a, b, policy.ab).input;
  expect(input.b_new_failures).toBe(1);
  expect((await evaluateDecisionNode({ spec: policy.ab.decision, input })).choice).toBe('b-regressed');
});
