import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import { S2_DECLARATION_RULES } from '../app-build/s2-declaration-rules.js';
import {
  graphLoopBudget,
  isS2CorrectionBudget,
  kstCalendarDay,
  reportedCostUsd,
  reserveDailyGraphRun,
  reserveGraphProviderCalls,
  validKstCalendarDay,
  type BudgetLockRunner,
} from './budget.js';

const directLock: BudgetLockRunner = (file, work) => {
  mkdirSync(dirname(file), { recursive: true });
  return work();
};

describe('RUNNER-SPLIT-BUDGET (src/graph-runner/runner/budget.ts)', () => {
  test('reportedCostUsd parses valid non-negative numbers and flags invalid/missing values', () => {
    expect(reportedCostUsd(JSON.stringify({ costUsd: 0.42 }))).toEqual({ costUsd: 0.42 });
    expect(reportedCostUsd(JSON.stringify({ ok: true }))).toEqual({ invalid: false });
    expect(reportedCostUsd(JSON.stringify({ costUsd: -1 }))).toEqual({ invalid: true });
    expect(reportedCostUsd(JSON.stringify({ costUsd: 'free' }))).toEqual({ invalid: true });
    expect(reportedCostUsd(JSON.stringify({ exit: 'done', mediaRef: 'media:one', provider: 'first', cost: { usd: 0.25, credits: null, payer: 'owner' } }))).toEqual({ costUsd: 0.25 });
    expect(reportedCostUsd(JSON.stringify({ exit: 'done', cost: { usd: null } }))).toEqual({ invalid: false });
    expect(reportedCostUsd(JSON.stringify({ exit: 'done', cost: { usd: -1 } }))).toEqual({ invalid: true });
    expect(reportedCostUsd(JSON.stringify({ exit: 'done', costUsd: null, cost: { usd: null } }))).toEqual({ invalid: true });
  });

  test('kstCalendarDay and validKstCalendarDay preserve Asia/Seoul calendar semantics', () => {
    expect(kstCalendarDay('2026-12-01T16:30:00.000Z')).toBe('2026-12-02');
    expect(validKstCalendarDay('2026-12-02')).toBe(true);
    expect(validKstCalendarDay('2026-02-30')).toBe(false);
    expect(validKstCalendarDay('not-a-date')).toBe(false);
  });

  test('graphLoopBudget extracts runs_per_day, llm_calls, and wall duration', () => {
    const graph = {
      loop: { budget: { runs_per_day: 3, llm_calls: 10, wall: '15m' } },
    } as unknown as GraphTemplateSpec;
    expect(graphLoopBudget(graph)).toEqual({
      runsPerDay: 3,
      llmCalls: 10,
      wallMs: 15 * 60_000,
      wallRaw: '15m',
    });
  });

  test('reserveDailyGraphRun and reserveGraphProviderCalls enforce limits and remain idempotent per runId', () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-split-budget-'));
    try {
      reserveDailyGraphRun(root, 'demo-graph', 'run-1', '2026-12-01T16:00:00.000Z', 1, directLock);
      // Re-reserving the same runId on the same day is idempotent.
      reserveDailyGraphRun(root, 'demo-graph', 'run-1', '2026-12-01T16:00:00.000Z', 1, directLock);
      expect(() =>
        reserveDailyGraphRun(root, 'demo-graph', 'run-2', '2026-12-01T16:05:00.000Z', 1, directLock),
      ).toThrow(/runs_per_day exceeded/);

      const scopes = [{ graphId: 'demo-graph', runId: 'run-1', llmCalls: 2 }];
      reserveGraphProviderCalls(root, scopes, directLock);
      reserveGraphProviderCalls(root, scopes, directLock);
      expect(() => reserveGraphProviderCalls(root, scopes, directLock)).toThrow(/llm_calls exceeded/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('isS2CorrectionBudget validates exact S2 correction budget shape', () => {
    const validLimit = S2_DECLARATION_RULES.limits;
    const validBudget = {
      maxCorrections: validLimit.maxCorrections,
      maxTotalVisits: validLimit.maxTotalVisits,
      deadlineAtMs: Date.now() + 60_000,
      catalogSnapshotDigest: 'a'.repeat(64),
    };
    expect(isS2CorrectionBudget(validBudget)).toBe(true);
    expect(isS2CorrectionBudget({ ...validBudget, catalogSnapshotDigest: 'invalid' })).toBe(false);
  });
});
