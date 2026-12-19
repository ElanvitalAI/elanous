/**
 * SIM — OR-DAILY-PACE-RUBRIC: OpenRouter daily budget pace enters the mix.yaml rubric.
 * Proves:
 *  1) OpenRouter `/api/v1/key` `usage_daily` folds into UnifiedUsageReport -> LlmUsageSnapshot (`spentTodayUsd`).
 *  2) `eln usage` pace table renders `openrouter:daily` (spent / daily budget / day elapsed ratio) with subscriptions first in burnOrder.
 *  3) Simulation scenes observe: daily budget under-use -> share rises · over-use -> share drops · credit floor reached -> 0.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { collectUnifiedUsage } from '../../budget/unified-usage.js';
import { livePacingLines } from '../../cli/usage-cli.js';
import { llmUsageCachePath, llmUsageSnapshotFromReport, parseLlmUsageSnapshot } from '../../statusline/sources/llm-usage.js';
import { mixLines } from './llm-pack-cli.js';
import { resetLlmAccountPackCache } from './llm-accounts.js';
import { burnOrder, effectiveMix, lintMix, paceRowsWithBudgets, parseMix, payerFactors, resetLivePacing, type MixPolicy } from './llm-mix.js';
import { simulatePrepaidWeek, type SimWindow } from './llm-mix-sim.js';
import { llmAccountsViewYaml } from './llm-pack.js';

const REPO = join(import.meta.dir, '../../..');
const shippedText = readFileSync(join(REPO, 'graphs/policies/llm/mix.yaml'), 'utf8');
const shipped = (() => {
  const r = parseMix(parse(shippedText));
  expect(r.errors).toEqual([]);
  // This file proves the OpenRouter daily pace rubric; the subscription usage curve (LLM-USAGE-PARTICIPATION-CURVE) has its own
  // proof in llm-mix.sim.test.ts — turn it off here so the 70 % subscription fixtures keep measuring the pace rubric alone.
  return { ...r.policy!, usageCurve: { ...r.policy!.usageCurve!, enabled: false } };
})();

const NOON_UTC = Date.UTC(2026, 11, 9, 12, 0, 0); // 12h into UTC day = 50% day elapsed
const root = mkdtempSync(join(tmpdir(), 'or-daily-pace-'));
const PACK_ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of PACK_ENV) savedEnv[k] = process.env[k];
  const dir = join(root, 'policy');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'no-overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  resetLlmAccountPackCache();
  resetLivePacing();
});

afterAll(() => {
  for (const k of PACK_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetLlmAccountPackCache();
  resetLivePacing();
  rmSync(root, { recursive: true, force: true });
});

describe('usage snapshot carries daily spend & eln usage renders openrouter:daily', () => {
  const noOtherProviders = {
    listCodexAccounts: () => [],
    fetchGrok: async () => ({ status: 'no-subscription' }) as never,
    resolveGrokCredential: () => null,
    zaiKey: () => undefined,
    readZaiLedger: () => [],
    resolveClaudeToken: () => null,
    readAcpUsage: async () => null,
  };

  test('OpenRouter /api/v1/key usage_daily → report.credits.spentTodayUsd → snapshot.accounts → eln usage pace row openrouter:daily', async () => {
    const report = await collectUnifiedUsage({
      ...noOtherProviders,
      openRouterKey: () => 'or-test-key',
      fetchOpenRouterImpl: (async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/api/v1/credits')) {
          return new Response(JSON.stringify({ data: { total_credits: 500, total_usage: 350 } }));
        }
        return new Response(JSON.stringify({ data: { limit: null, limit_remaining: null, usage_daily: 75 } }));
      }) as typeof fetch,
    });
    const orRow = report.rows.find(r => r.provider === 'openrouter')!;
    expect(orRow.credits).toMatchObject({ status: 'ok', balance: 150, spentTodayUsd: 75 });

    const snap = llmUsageSnapshotFromReport(report, NOON_UTC);
    expect(parseLlmUsageSnapshot(JSON.stringify(snap))!.accounts).toEqual([
      { provider: 'openrouter', account: 'default', usedPercent: 70, left: '$150', leftUsd: 150, spentTodayUsd: 75, status: 'ok' },
    ]);

    const lines = livePacingLines(report, NOON_UTC);
    const dailyLine = lines.find(l => l.includes('openrouter:daily'));
    expect(dailyLine).toBeDefined();
    // 75 / 300 daily budget = 25% Budget used at 50% day elapsed → pace 0.5 → cold ×1.5
    expect(dailyLine).toContain('사용 25%/100%');
    expect(dailyLine).toContain('pace 0.5');
    expect(dailyLine).toContain('×1.5');
    const orderLine = lines.find(l => l.includes('권장 소진 순서:'));
    expect(orderLine).toContain('openrouter:default');
  });

  test('snapshot read failure appears in the policy output without changing routing factors', () => {
    // A directory at the cache path causes a real read failure, independently of permissions/root.
    const path = llmUsageCachePath();
    mkdirSync(path, { recursive: true });
    resetLivePacing();
    try {
      const lines = mixLines(NOON_UTC).join('\n');
      expect(lines).toContain('스냅샷 읽기 실패');
      expect(lines).toContain('계산 불가');
    } finally {
      rmSync(path, { recursive: true, force: true });
      resetLivePacing();
    }
  });

  test('empty usage report explicitly says pace cannot be calculated', async () => {
    const report = await collectUnifiedUsage({ ...noOtherProviders, openRouterKey: () => undefined });
    expect(llmUsageSnapshotFromReport(report, NOON_UTC).accounts).toEqual([]);
    expect(livePacingLines(report, NOON_UTC).join('\n')).toContain('계산 불가');
  });

  test('burnOrder keeps subscriptions ahead of prepaid even when openrouter:daily is cold', () => {
    const rows = paceRowsWithBudgets(
      [
        { provider: 'codex', account: 'team', usedPercent: 10, resetsIn: '6d 0h', status: 'ok' },
        { provider: 'grok', account: 'default', usedPercent: 9, resetsIn: '2d 0h', status: 'ok' },
        { provider: 'openrouter', account: 'default', usedPercent: 70, leftUsd: 150, spentTodayUsd: 30, status: 'ok' },
      ],
      { 'grok:default': 80, 'openrouter:default': null },
      shipped,
      NOON_UTC,
      NOON_UTC,
      { 'openrouter:default': { dailyCreditBudget: 300, creditFloor: 5 } },
    );
    expect(rows.find(r => r.id === 'openrouter:daily')).toMatchObject({ pace: 0.2, state: 'cold', factor: 1.5 });
    expect(burnOrder(rows, ['openrouter:default'])).toEqual(['grok:default', 'openai-codex:team', 'openrouter:default']);
  });
});

describe('rubric response: low daily spend → share rises · high daily spend → share drops · floor reached → 0', () => {
  const base = { luna: 40, glm: 30, grok: 20, 'or-hydrogen': 10 };
  const evalAt = (spentTodayUsd: number, leftUsd: number) => {
    const rows = paceRowsWithBudgets(
      [
        { provider: 'codex', account: 'team', usedPercent: 70, resetsIn: '3d 12h', status: 'ok' },
        { provider: 'zai', account: 'plan-week', usedPercent: 70, resetsIn: '3d 12h', status: 'ok' },
        { provider: 'grok', account: 'default', usedPercent: 70, resetsIn: '3d 12h', status: 'ok' },
        { provider: 'openrouter', account: 'default', usedPercent: 70, leftUsd, spentTodayUsd, status: 'ok' },
      ],
      { 'openrouter:default': null },
      shipped,
      NOON_UTC,
      NOON_UTC,
      { 'openrouter:default': { dailyCreditBudget: 300, creditFloor: 5 } },
    );
    const orDaily = rows.find(r => r.id === 'openrouter:daily')!;
    const factors = payerFactors(rows, shipped, 'NORMAL');
    const mix = effectiveMix(base, shipped, factors);
    return { orDaily, factors, share: mix['or-hydrogen']! };
  };

  test('rubric states progress monotonically: cold (55.1%) > even (45%) > warm (38%) > hot (29%) > floor/cap (0%)', () => {
    const cold = evalAt(30, 150);   // 10% / 50% = pace 0.2 (< 0.7) → cold ×1.5
    const even = evalAt(120, 150);  // 40% / 50% = pace 0.8 → even ×1
    const warm = evalAt(150, 150);  // 50% / 50% = pace 1.0 (> 0.95) → warm ×0.75
    const hot = evalAt(180, 150);   // 60% / 50% = pace 1.2 (> 1.15) → hot ×0.5
    const dailyCap = evalAt(300, 150);
    const floorHit = evalAt(30, 5); // balance $5 ≤ floor $5

    expect(cold.orDaily).toMatchObject({ pace: 0.2, state: 'cold', factor: 1.5 });
    expect(even.orDaily).toMatchObject({ pace: 0.8, state: 'even', factor: 1 });
    expect(warm.orDaily).toMatchObject({ pace: 1, state: 'warm', factor: 0.75 });
    expect(hot.orDaily).toMatchObject({ pace: 1.2, state: 'hot', factor: 0.5 });
    expect(dailyCap.orDaily).toMatchObject({ state: 'at_cap', factor: 0 });
    expect(floorHit.orDaily).toMatchObject({ state: 'at_cap', factor: 0 });

    expect(cold.share).toBeGreaterThan(even.share);
    expect(even.share).toBe(45);
    expect(cold.share).toBe(55.1);
    expect(warm.share).toBe(38);
    expect(hot.share).toBe(29);
    expect(warm.share).toBeLessThan(even.share);
    expect(hot.share).toBeLessThan(warm.share);
    expect(dailyCap.share).toBe(0);
    expect(floorHit.share).toBe(0);
  });

  test('sim scene: hourly run transitions under-use (cold) → over-use (hot drop) and stops at floor (0%)', () => {
    const windows: SimWindow[] = [
      // 출처: #42965 sim fixture — three open subscription windows pushed hot to observe OpenRouter spill
      { id: 'openai-codex:team', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 50, unitsPerPercent: 10 }, // 출처: #42965 sim fixture
      { id: 'zai:plan-week', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 50, unitsPerPercent: 10 }, // 출처: #42965 sim fixture
      { id: 'grok:default', capPercent: 100, windowHours: 168, endHour: 168, usedAtStart: 50, unitsPerPercent: 10 }, // 출처: #42965 sim fixture
    ];
    // Calm morning (d=2 → cold ×1.5), then burst demand (d=80 → hot ×0.5, then daily cap ×0).
    const sim = simulatePrepaidWeek({
      policy: shipped,
      base,
      windows,
      demand: h => (h < 6 ? 2 : 80),
      hours: 24,
      prepaid: { dailyCreditBudget: 300, creditFloor: 5, initialBalanceUsd: 1000, usdPerUnit: 1 },
    });
    const trace = sim.hourlyPrepaid!;
    const coldH = trace.find(t => t.hour >= 3 && t.state === 'cold')!;
    const hotH = trace.find(t => t.state === 'hot')!;
    const capH = trace.find(t => t.state === 'at_cap')!;
    expect(coldH.factor).toBe(1.5);
    expect(hotH.factor).toBe(0.5);
    expect(coldH.sharePercent).toBeGreaterThan(hotH.sharePercent);
    expect(capH.factor).toBe(0);
    expect(capH.sharePercent).toBe(0);

    // Balance starting near floor ($20 with $5 floor) hits floor and drops OpenRouter share to 0.
    const floorSim = simulatePrepaidWeek({
      policy: shipped,
      base,
      windows,
      demand: () => 20,
      hours: 24,
      prepaid: { dailyCreditBudget: 300, creditFloor: 5, initialBalanceUsd: 20, usdPerUnit: 1 },
    });
    const fTrace = floorSim.hourlyPrepaid!;
    const hitIdx = fTrace.findIndex(t => t.balanceUsd <= 5);
    expect(hitIdx).not.toBe(-1);
    expect(fTrace[hitIdx + 1]!.state).toBe('at_cap');
    expect(fTrace[hitIdx + 1]!.sharePercent).toBe(0);
    expect(fTrace[hitIdx + 1]!.balanceUsd).toBe(fTrace[hitIdx]!.balanceUsd);
  });

  test('shipped mix.yaml passes lintMix cleanly', () => {
    const ctx = {
      handModels: ['luna', 'glm', 'glm-flash', 'grok', 'or-glm', 'or-glm-flash', 'or-hydrogen', 'terra', 'or-luna', 'sol'],
      kinds: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand', 'codex-hand'],
      voiceGrades: { super: ['grok', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'], high: ['glm-plan', 'grok', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'], base: ['luna-default', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'] },
      payers: ['openai-codex', 'grok', 'zai', 'openrouter', 'claude', 'agy'],
      opPhases: ['NORMAL', 'ACCEL', 'SURGE', 'MAINT', 'BUDGET-TIGHT', 'RECOVERY'],
    };
    const policy: MixPolicy = shipped;
    expect(lintMix(policy, ctx)).toEqual([]);
  });
});
