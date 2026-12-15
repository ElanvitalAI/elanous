// CHILD-HARNESS-PARALLEL-BATCH — unit tests. Expected values are independent literals (rule 11), not product constants.
import { expect, test } from 'bun:test';
import { host, POLICY } from './fixtures/fleet-batch-policy.js';
import { batchSummaryLine, planFleetBatch } from './fleet-batch.js';

// 출처: #42726 fixture capsule — 1 GiB peak RSS × 60 min = exactly 1 GB·h (sample numbers, not policy)
const ONE_GB_HOUR = { rss_mb: 1024, minutes: 60 };

test('only confirmed output PRs count, not references or repeated output mentions', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'change' }, { goal: 'repeat' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const measurement = { driver: 'child-harness', ...ONE_GB_HOUR, source: 'test' };
  const envelopes = [
    { id: 'g1', goal: 'change', lane: 'a', workerId: 'w1', state: 'done' as const, summary: 'output https://github.com/o/r/pull/10, reference https://github.com/o/r/pull/99', left: [], measurement, outputPr: 'o/r#10' },
    { id: 'g2', goal: 'repeat', lane: 'b', workerId: 'w2', state: 'done' as const, summary: 'https://github.com/o/r/pull/10 again', left: [], measurement, outputPr: 'o/r#10' },
  ];
  expect(batchSummaryLine(plan, envelopes, 2, 0)).toContain('GB·h/PR 2.0000');
});

test('batchSummaryLine contains literal refused and done counts', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'alpha' }, { goal: 'beta' }, { goal: 'gamma' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const summary = batchSummaryLine(plan, [
    { id: 'g1', goal: 'alpha', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'beta', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'gamma', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(summary).toContain('refused 1');
  expect(summary).toContain('done 2');
});

test('batchSummaryLine reports one refused and two done envelopes', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'red' }, { goal: 'green' }, { goal: 'blue' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'red', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'green', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'blue', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('batch summary counts one refused and two done envelopes', () => {
  const goals = [{ goal: 'a' }, { goal: 'b' }, { goal: 'c' }];
  const plan = planFleetBatch({ goals, kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'a', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'b', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'c', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('batch summary includes refused and done counts for three envelopes', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'first' }, { goal: 'second' }, { goal: 'third' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const summary = batchSummaryLine(plan, [
    { id: 'g1', goal: 'first', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'second', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'third', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(summary).toContain('refused 1');
  expect(summary).toContain('done 2');
});

test('batchSummaryLine reports refused 1 and done 2 for three envelopes', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'one' }, { goal: 'two' }, { goal: 'three' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'one', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'two', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'three', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('batchSummaryLine includes literal counts for one refusal and two completions', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'alpha' }, { goal: 'beta' }, { goal: 'gamma' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const line = batchSummaryLine(plan, [
    { id: 'g1', goal: 'alpha', lane: 'lane:g1', workerId: null, state: 'refused', summary: '', left: [] },
    { id: 'g2', goal: 'beta', lane: 'lane:g2', workerId: null, state: 'done', summary: '', left: [] },
    { id: 'g3', goal: 'gamma', lane: 'lane:g3', workerId: null, state: 'done', summary: '', left: [] },
  ], 2, 0);
  expect(line).toContain('refused 1');
  expect(line).toContain('done 2');
});

test('GB-hours per PR uses measured capsules and distinct PR links, never missing samples', () => {
  const plan = planFleetBatch({ goals: [{ goal: 'a' }], kind: 'child-harness', host: host(16), policy: POLICY });
  const e = { id: 'g1', goal: 'a', lane: 'lane:g1', workerId: 'w', state: 'done' as const, outputPr: 'o/r#42', summary: 'https://github.com/o/r/pull/42', left: [], measurement: { driver: 'child-harness', ...ONE_GB_HOUR, source: 'sample' } };
  expect(batchSummaryLine(plan, [e], 1, 0, 1048576)).toContain('GB·h/PR 1.0000 · idle RSS 1.0 MiB · worktrees left 0');
  expect(batchSummaryLine(plan, [{ ...e, measurement: { ...e.measurement, rss_mb: null } }], 1, 0)).toContain('GB·h/PR unmeasured');
  expect(batchSummaryLine(plan, [{ ...e, state: 'failed' }], 1, 0)).toContain('GB·h/PR unmeasured');
  expect(batchSummaryLine(plan, [{ ...e, measurement: { ...e.measurement, minutes: NaN } }], 1, 0)).toContain('GB·h/PR unmeasured');
});
