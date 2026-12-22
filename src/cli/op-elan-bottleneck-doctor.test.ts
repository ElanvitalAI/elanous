import { expect, test } from 'bun:test';
import { loadDoctor } from '../kit/bottleneck-doctor/live.js';
import type { Facts } from '../kit/bottleneck-doctor/index.js';
import { diagnoseBottleneck } from './op-elan-bottleneck-doctor.js';

const config = loadDoctor();
const at = Date.parse('2026-12-07T00:36:00Z');
const facts: Facts = {
  at, throughputAt: null, overloadedHosts: [],
  risk: { at: '2026-12-07T00:36:00.000Z', schema: 'risk-phase@1', phase: 'test', sources: {} },
  metrics: { lands_per_hour: 3, idle_with_work: 2 },
};

test('selects the policy-earliest red stage and drafts its policy prescription deterministically', () => {
  const expected = {
    selection: { candidates: [{ stage: 'supply', metric: 'idle_with_work', bound: 0, below: false,
      owner: 'DSP', action: '일 있는 유휴 손 배정', cause_key: 'idle-hands', score: 0,
      cause_reason: 'binding: idle_with_work=2 > 0' }], ignite: false },
    prescription: { stage: 'supply', metric: 'idle_with_work', bound: 0, below: false,
      owner: 'DSP', action: '일 있는 유휴 손 배정', cause_key: 'idle-hands', score: 0,
      due_at: '2026-12-07T01:06:00.000Z', verify: 'idle_with_work==0',
      cause_reason: 'binding: idle_with_work=2 > 0' },
  };
  expect(diagnoseBottleneck(facts, config)).toEqual(expected);
  expect(diagnoseBottleneck({ ...facts, metrics: { idle_with_work: 2, lands_per_hour: 3 } }, config)).toEqual(expected);
  expect(diagnoseBottleneck(facts, config)).toEqual(expected);
});

test('preserves baseline selection for empty, green, and nonmatching observations', () => {
  const baseline = { selection: { candidates: [], ignite: false }, prescription: null };
  expect(diagnoseBottleneck({ ...facts, metrics: {} }, config)).toEqual(baseline);
  expect(diagnoseBottleneck({ ...facts, metrics: { idle_with_work: 0 } }, config)).toEqual(baseline);
  expect(diagnoseBottleneck({ ...facts, metrics: { unrelated: 5, 'non_policy_1': 99 } }, config)).toEqual(baseline);
});

test('prioritizes directly constrained throughput across large multi-red batches', () => {
  const extraMetrics = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`deferred_metric_${i}`, i + 1]));
  const multiRed = {
    ...facts,
    metrics: {
      ...extraMetrics,
      lands_per_hour: 1,
      greens_per_hour: 1,
      review_tick_health: 20,
      pregate_waiting: 50,
      idle_with_work: 3,
    },
  };
  const first = diagnoseBottleneck(multiRed, config);
  expect(first.selection.candidates[0]?.stage).toBe('review');
  expect(first.selection.candidates[0]?.metric).toBe('review_tick_health');
  expect(first.selection.ignite).toBe(false);
  expect(first.prescription?.owner).toBe('REVIEW-LOOP');
  expect(diagnoseBottleneck({ ...multiRed, metrics: Object.fromEntries(Object.entries(multiRed.metrics).reverse()) }, config)).toEqual(first);

  // Once the direct constraint clears, the policy-earliest remaining red is selected.
  const cleared = { ...multiRed.metrics, review_tick_health: 0 };
  const nextStage = diagnoseBottleneck({ ...multiRed, metrics: cleared }, config);
  expect(nextStage.selection.candidates[0]?.stage).toBe('supply');
  expect(nextStage.selection.candidates[0]?.metric).toBe('idle_with_work');
  expect(diagnoseBottleneck({ ...multiRed, metrics: Object.fromEntries(Object.entries(cleared).reverse()) }, config)).toEqual(nextStage);
});

test('derives the draft from changed policy rather than hard-coded text', () => {
  const risk = { ...config.risk, bottlenecks: config.risk.bottlenecks.map(row => row.id === 'idle-hands'
    ? { ...row, owner: 'FIXTURE', knob: 'fixture action' } : row) };
  const policy = { ...config.policy, due_min: 45 };
  expect(diagnoseBottleneck(facts, { ...config, risk, policy }).prescription).toMatchObject({
    owner: 'FIXTURE',
    action: 'fixture action',
    due_at: '2026-12-07T01:21:00.000Z',
  });
});
