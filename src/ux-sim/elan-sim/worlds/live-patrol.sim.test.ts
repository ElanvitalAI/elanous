import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runElanSimFile } from '../run.js';

test('historical stale home is pinned as a known defect', async () => {
  const result = await runElanSimFile(join(import.meta.dir, '../scenes/live-patrol/pr-steward-stalled.yaml'), 'live-patrol');
  expect(result.errors).toEqual([]);
  expect(result.receipt?.verdict).toBe('known-defect');
  expect(result.receipt?.knownDefect?.cell).toBe('ELAN-SWEEP-PR-STEWARD-STALLED');
  expect(result.receipt?.expect[0]?.why).toContain('pr-steward: 마지막 틱 2026-12-19T08:30Z · 12.7일 ≥ 3일');
});

test('TA land rate stale tick is pinned as a known defect', async () => {
  const result = await runElanSimFile(join(import.meta.dir, '../scenes/live-patrol/elan-sweep-ta-land-rate-stalled.yaml'), 'live-patrol');
  expect(result.errors).toEqual([]);
  expect(result.receipt?.verdict).toBe('known-defect');
  expect(result.receipt?.knownDefect?.cell).toBe('ELAN-SWEEP-TA-LAND-RATE-STALLED');
  expect(result.receipt?.expect[0]?.why).toContain('ta-land-rate: 마지막 틱 2026-12-08T22:48Z · 23.2일 ≥ 3일');
});
