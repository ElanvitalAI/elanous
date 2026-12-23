import { expect, test } from 'bun:test';
import { capsuleKpi, capsuleKpiLines, shareTarget } from './capsule-kpi.js';
import type { Fact } from './ledger.js';
const job: Fact = { ts: '2026-12-20T11:30:00Z', type: 'work', state: 'capsule-outcome', ref: 'job',
  capsule: { contract: 'capsule-kpi@1', body: 'in-process', levels: ['L0', 'L2b'], requiredLevel: 'L2b' } };

test('missing producer evidence stays unmeasured in all three rows', () => {
  expect(capsuleKpiLines(capsuleKpi([]))).toEqual([
    'Subagent share: n/a (0/0 capsule jobs) · target ≥70% · UNMEASURED',
    'Promotion rate by source level: L0 n/a (0/0) · L1 n/a (0/0) · L2a n/a (0/0) · L2b n/a (0/0)',
    'Over-isolation rate: n/a (0/0 L3 jobs)',
  ]);
});
test('skipped levels are not visits; latest job evidence wins despite replay order', () => {
  const old = { ...job, ts: '2026-12-20T11:00:00Z', capsule: { ...job.capsule!, levels: ['L0'] as const } };
  const k = capsuleKpi([job, old, job]);
  expect(k.jobs).toBe(1);
  expect(k.promotions.map(p => p.pct)).toEqual([100, null, null, 0]);
});
test('partial or invalid paths never turn unknown isolation into zero', () => {
  for (const levels of [undefined, [], ['L3', 'L0'], ['L0', 'L0'], ['unknown']]) {
    const bad = { ...job, capsule: { ...job.capsule, levels } } as Fact;
    const k = capsuleKpi([bad]);
    expect(k.share).toBe(100);
    expect(k.overIsolation).toBeNull();
    expect(k.promotions.every(p => p.pct === null)).toBe(true);
  }
  const missingReason = { ...job, capsule: { ...job.capsule!, levels: ['L3'] as const, requiredLevel: undefined } };
  expect(capsuleKpi([missingReason]).overIsolation).toBeNull();
});
test('unknown body makes share unmeasured; unrelated work is outside the evidence cohort', () => {
  expect(capsuleKpi([{ ...job, capsule: { ...job.capsule!, body: 'unknown' } } as unknown as Fact]).share).toBeNull();
  expect(capsuleKpi([{ ...job, state: 'claimed' }, { ...job, ref: undefined }]).jobs).toBe(0);
});
test('policy target clamps on read and rejects non-numbers', () => {
  expect(shareTarget(-1)).toBe(0);
  expect(shareTarget(101)).toBe(100);
  expect(shareTarget()).toBe(70);
  expect(() => shareTarget(NaN)).toThrow();
});

test('rounding up to the displayed target does not hide a below-target share', () => {
  const rows = Array.from({ length: 2001 }, (_, i): Fact => ({ ...job, ref: `job-${i}`,
    capsule: { ...job.capsule!, body: i < 1400 ? 'in-process' : 'pod' } }));
  expect(capsuleKpi(rows)).toMatchObject({ share: 70, status: 'WARN' });
});
