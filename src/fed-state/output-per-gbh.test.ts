import { expect, test } from 'bun:test';
import { computeOutputPerGbh, formatOutputPerGbh } from './output-per-gbh.js';

const H = 3_600_000;
const since = 0;
const until = H;

test('usable output per memory and disk GB·h attributes outputs to each level and body bucket', () => {
  const lines = [
    JSON.stringify({ id: 'a', level: 'L0', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.16, diskGb: 0 }),
    JSON.stringify({ id: 'b', level: 'L2b', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.5, diskGb: 0.04 }),
    JSON.stringify({ id: 'c', level: 'L3', body: 'child-harness', startedAt: 0, endedAt: H, memoryGb: 2, diskGb: 3 }),
  ];
  const outputs = [{ capsuleId: 'a' }, { capsuleId: 'c' }];
  const kpi = computeOutputPerGbh(lines, outputs, since, until);
  expect(kpi.output).toBe(2);
  expect(kpi.outputPerMemoryGbH).toBeCloseTo(2 / (0.16 + 0.5 + 2), 5);
  expect(kpi.outputPerDiskGbH).toBeCloseTo(2 / (0.04 + 3), 5);
  expect(kpi.byLevelBody.map(b => `${b.level}/${b.body}`)).toEqual(['L0/subagent', 'L2b/subagent', 'L3/child-harness']);
  expect(kpi.byLevelBody[0]).toMatchObject({ level: 'L0', body: 'subagent', output: 1, outputPerMemoryGbH: 1 / 0.16, outputPerDiskGbH: 0 });
  expect(kpi.byLevelBody[1]).toMatchObject({ level: 'L2b', body: 'subagent', output: 0, outputPerMemoryGbH: 0, outputPerDiskGbH: 0 });
  expect(kpi.byLevelBody[2]).toMatchObject({ level: 'L3', body: 'child-harness', output: 1, outputPerMemoryGbH: 0.5, outputPerDiskGbH: Number((1 / 3).toFixed(6)) });
  expect(kpi.excluded).toBe(0);
  expect(kpi.note).toBeNull();
  expect(formatOutputPerGbh(kpi)).toContain('L2b/subagent');
});

test('no output in the window is 0 with a note', () => {
  const lines = [JSON.stringify({ id: 'a', level: 'L1', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.2, diskGb: 0.01 })];
  const kpi = computeOutputPerGbh(lines, [], since, until);
  expect(kpi.output).toBe(0);
  expect(kpi.outputPerMemoryGbH).toBe(0);
  expect(kpi.outputPerDiskGbH).toBe(0);
  expect(kpi.note).toBe('no output in window');
  expect(formatOutputPerGbh(kpi)).toContain('note: no output in window');
});

test('outputs without matching capsule rows are excluded and distinguish missing capsule evidence from no output', () => {
  const lines = [JSON.stringify({ id: 'a', level: 'L1', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 1, diskGb: 0.5 })];
  const noRows = computeOutputPerGbh([], [{ capsuleId: 'missing' }], since, until);
  expect(noRows.output).toBe(0);
  expect(noRows.excluded).toBe(1);
  expect(noRows.note).toBe('missing capsule evidence');

  const unmatched = computeOutputPerGbh(lines, [{ capsuleId: 'other' }, { capsuleId: null }], since, until);
  expect(unmatched.output).toBe(0);
  expect(unmatched.excluded).toBe(2);
  expect(unmatched.note).toBe('missing capsule evidence');
  expect(formatOutputPerGbh(unmatched)).toContain('excluded=2');
  expect(formatOutputPerGbh(unmatched)).toContain('note: missing capsule evidence');
});

test('a row missing its capsule identity is excluded and not charged', () => {
  const lines = [
    JSON.stringify({ level: 'L2a', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 9, diskGb: 9 }),
    JSON.stringify({ id: 'ok', level: 'L0', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.1, diskGb: 0 }),
    '{not json',
  ];
  const kpi = computeOutputPerGbh(lines, [{ capsuleId: 'ok' }], since, until);
  expect(kpi.excluded).toBe(2);
  expect(kpi.memoryGbH).toBeCloseTo(0.1, 5);
  expect(kpi.byLevelBody).toHaveLength(1);
});

test('switching the measure off reports zero instead of the rates', () => {
  const lines = [JSON.stringify({ id: 'a', level: 'L0', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 1, diskGb: 1 })];
  const kpi = computeOutputPerGbh(lines, [{ capsuleId: 'a' }], since, until, { enabled: false });
  expect(kpi.outputPerMemoryGbH).toBe(0);
  expect(kpi.byLevelBody).toEqual([]);
  expect(kpi.note).toBe('output per GB·h switched off');
});
