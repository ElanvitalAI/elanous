// PR-INVENTORY-KPI — kit/pr-aging/inventory: the four «PR 재고» numbers · null when unmeasured · the fed kpi line.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { prAgingPolicyPath } from './index.js';
import { inventoryMeasures, NO_INVENTORY, parsePrInventoryPolicy, prInventory, prInventoryLine } from './inventory.js';

const NOW = Date.parse('2026-12-19T06:00:00Z');
const H = 3_600_000;
const pol = parsePrInventoryPolicy(readFileSync(prAgingPolicyPath(), 'utf8'));

describe('PR-INVENTORY-KPI', () => {
  test('policy is the pr-aging.yaml inventory section · a missing key throws', () => {
    // 출처: #48237 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(pol).toEqual({ draftStaleHours: 24, untouchedAfterFailHours: 4, agePercentile: 90, maxAgeMin: 180, passedWaitingHours: 1 });
    expect(() => parsePrInventoryPolicy('inventory: { draft_stale_hours: 24 }')).toThrow(/untouched_after_fail_hours/);
  });

  test('a RED newer than the window does not count · the review FAIL uses the head time · a newer commit clears it', () => {
    const inv = prInventory([
      { pr: 1, draft: false, headAt: { at: NOW - 6 * H, source: 'commit' }, redSteps: ['changed-tsc'], redAt: NOW - 5 * H, createdAt: NOW - 10 * H },
      { pr: 2, draft: false, headAt: { at: NOW - 6 * H, source: 'commit' }, redSteps: ['focused'], redAt: NOW - 1 * H, createdAt: NOW - 20 * H },
      { pr: 3, draft: false, headAt: { at: NOW - 5 * H, source: 'commit' }, redSteps: [], reviewFail: true, createdAt: NOW - 30 * H },
      { pr: 4, draft: false, headAt: { at: NOW - 1 * H, source: 'commit' }, redSteps: [], reviewFail: true, createdAt: NOW - 40 * H },
    ], pol, NOW);
    expect(inv.untouchedAfterFail).toEqual([1, 3]);
    expect(inv.red_fail_untouched_4h).toBe(2);
    expect(inv.pr_age_p90_h).toBe(40);
    expect(inv.draft_stale_24h).toBe(0);
  });

  test('the triage file measures are null when stale or the policy is unreadable', () => {
    const inv = prInventory([], pol, NOW);
    expect(inventoryMeasures(inv, pol, NOW)).toEqual({ openPrInventory: 0, prAgeP90H: 0, draftStale24h: 0, redFailUntouched4h: 0, passedWaiting1h: null });
    expect(inventoryMeasures(inv, pol, NOW + (pol.maxAgeMin + 1) * 60_000)).toEqual(NO_INVENTORY);
    expect(inventoryMeasures({ at: 'x' }, pol, NOW)).toEqual(NO_INVENTORY);
  });

  test('the fed kpi line shows 미측정 per null and UNMEASURED when all are null', () => {
    expect(prInventoryLine(NO_INVENTORY)).toMatch(/^PR 재고 \(PR-LEAD\): UNMEASURED/);
    expect(prInventoryLine({ openPrInventory: 819, prAgeP90H: null, draftStale24h: 3, redFailUntouched4h: 2, passedWaiting1h: 4 }, { openPrInventory: '≤150' }))
      .toBe('PR 재고 (PR-LEAD): 열린 819/≤150 · 나이 p90 미측정 · 24h 묵은 draft 3 · RED/FAIL 4h 방치 2 · 통과 뒤 1h 대기 4');
  });
});
