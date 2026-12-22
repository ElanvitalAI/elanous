import { expect, test } from 'bun:test';
import { computeOutputPerGbh, formatOutputPerGbh } from './output-per-gbh.js';

const H = 3_600_000;
const since = 0;
const until = H;

test('usable output per memory and disk GB·h splits by level and body', () => {
  const lines = [
    JSON.stringify({ id: 'a', level: 'L0', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.16, diskGb: 0, output: 1 }),
    JSON.stringify({ id: 'b', level: 'L2b', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.5, diskGb: 0.04 }),
    JSON.stringify({ id: 'c', level: 'L3', body: 'child-harness', startedAt: 0, endedAt: H, memoryGb: 2, diskGb: 3 }),
  ];
  const kpi = computeOutputPerGbh(lines, 2, since, until);
  expect(kpi.output).toBe(2);
  expect(kpi.outputPerMemoryGbH).toBeCloseTo(2 / (0.16 + 0.5 + 2), 5);
  expect(kpi.outputPerDiskGbH).toBeCloseTo(2 / (0.04 + 3), 5);
  expect(kpi.byLevelBody.map(b => `${b.level}/${b.body}`)).toEqual(['L0/subagent', 'L2b/subagent', 'L3/child-harness']);
  expect(kpi.excluded).toBe(0);
  expect(kpi.note).toBeNull();
  expect(formatOutputPerGbh(kpi)).toContain('L2b/subagent');
});

test('no output in the window is 0 with a note', () => {
  const lines = [JSON.stringify({ id: 'a', level: 'L1', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.2, diskGb: 0.01 })];
  const kpi = computeOutputPerGbh(lines, 0, since, until);
  expect(kpi.output).toBe(0);
  expect(kpi.outputPerMemoryGbH).toBe(0);
  expect(kpi.outputPerDiskGbH).toBe(0);
  expect(kpi.note).toBe('no output in window');
  expect(formatOutputPerGbh(kpi)).toContain('note: no output in window');
});

test('a row missing its capsule identity is excluded and not charged', () => {
  const lines = [
    JSON.stringify({ level: 'L2a', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 9, diskGb: 9 }),
    JSON.stringify({ id: 'ok', level: 'L0', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 0.1, diskGb: 0 }),
    '{not json',
  ];
  const kpi = computeOutputPerGbh(lines, 1, since, until);
  expect(kpi.excluded).toBe(2);
  expect(kpi.memoryGbH).toBeCloseTo(0.1, 5);
  expect(kpi.byLevelBody).toHaveLength(1);
});

test('switching the measure off reports zero instead of the rates', () => {
  const lines = [JSON.stringify({ id: 'a', level: 'L0', body: 'subagent', startedAt: 0, endedAt: H, memoryGb: 1, diskGb: 1 })];
  const kpi = computeOutputPerGbh(lines, 4, since, until, { enabled: false });
  expect(kpi.outputPerMemoryGbH).toBe(0);
  expect(kpi.byLevelBody).toEqual([]);
  expect(kpi.note).toBe('output per GB·h switched off');
});
