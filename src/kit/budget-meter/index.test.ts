import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import {
  DEFAULT_FALLBACK_TIER,
  DEFAULT_NOTIFY_AT_PCT,
  evaluateBudget as legacyEvaluateBudget,
} from '../../budget-guard/budget-guard.js';
import { simWorldDevices, simWorldScenarios } from '../../ux-sim/sim-world/alloc-budget/scenarios.js';
import { seededRandom } from '../../ux-sim/sim-world/fed-org/model.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import {
  defaultFallbackTier,
  defaultNotifyAtPct,
  evaluateBudget,
  grantLlm,
  meterBudgetSnapshot,
  type AllocUsageSnapshot,
} from './index.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const paidMembership = { currentTier: () => 'pro' as const };
const freeMembership = { currentTier: () => 'free' as const };

describe('kit/budget-meter (BUDGET-INTO-KIT-METER)', () => {
  test('evaluateBudget matches budget-guard facade across passive, ok, warning, cap-exceeded, and free-tier fail-closed', () => {
    expect(DEFAULT_FALLBACK_TIER).toBe(defaultFallbackTier);
    expect(DEFAULT_NOTIFY_AT_PCT).toBe(defaultNotifyAtPct);

    const passive = evaluateBudget({ budget: undefined, monthSoFarUsd: 42, membership: paidMembership });
    expect(passive).toEqual({ status: 'ok', percent: null, notifyAtPct: 80 }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(legacyEvaluateBudget({ budget: undefined, monthSoFarUsd: 42, membership: paidMembership })).toEqual(passive);

    const warn = evaluateBudget({ budget: { monthlyUsdCap: 100, notifyAtPct: 80 }, monthSoFarUsd: 85, membership: paidMembership }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(warn.status).toBe('warning');
    expect(warn.percent).toBe(85); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(warn.recommendedFallback).toBe('budget');
    expect(legacyEvaluateBudget({ budget: { monthlyUsdCap: 100, notifyAtPct: 80 }, monthSoFarUsd: 85, membership: paidMembership })).toEqual(warn); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    const exceeded = evaluateBudget({ budget: { monthlyUsdCap: 50, fallbackTier: 'balanced' }, monthSoFarUsd: 60, membership: paidMembership }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(exceeded.status).toBe('cap-exceeded');
    expect(exceeded.recommendedFallback).toBe('balanced');

    const denied = evaluateBudget({ budget: { monthlyUsdCap: 50 }, monthSoFarUsd: 60, membership: freeMembership }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(denied.status).toBe('ok');
    expect(denied.percent).toBe(120); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(denied.alertsDenied?.feature).toBe('router.budget_alerts');
  });

  test('meterBudgetSnapshot reads allocation lease ledger + monthly USD guard in one unified view', () => {
    const dir = mkdtempSync(join(tmpdir(), 'budget-meter-snap-'));
    temps.push(dir);
    const ledgerPath = join(dir, 'resource-ledger', 'events.jsonl');
    const now = new Date('2026-12-01T02:00:00.000Z');
    const snap: AllocUsageSnapshot = {
      ts: now.getTime(),
      accounts: [
        { provider: 'codex', account: 'acct-a', usedPercent: 40, resetsIn: '2h 0m', status: 'ok' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        { provider: 'openrouter', account: 'main', usedPercent: null, leftUsd: 500, status: 'ok' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      ],
    };

    const g = grantLlm(
      { provider: 'codex', account: 'acct-a', purpose: 'work', ttlMs: 30 * 60_000 }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      { path: ledgerPath, now: () => now, snapshot: () => snap, env: { ELANOUS_TRACK: 'HAND-SIM' }, cwd: '/' },
    );
    expect(g.status).toBe('granted');
    expect(Boolean(g.id)).toBe(true);

    const unified = meterBudgetSnapshot({
      ledgerPath,
      now,
      snapshot: snap,
      budget: { monthlyUsdCap: 100, notifyAtPct: 80 }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      monthSoFarUsd: 90, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      membership: paidMembership,
    });
    expect(unified.guard.status).toBe('warning');
    expect(Boolean(unified.summaryLine)).toBe(true);
    expect(unified.kpi.total >= 1).toBe(true); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (at least 1 grant row)
  });

  test('guardian alloc-budget sim-world suite stays 100% green under kit/budget-meter', async () => {
    const pack = parse(readFileSync(join(import.meta.dir, '../../ux-sim/worlds/sim-world-alloc-budget.yaml'), 'utf8')) as {
      scenarios: { id: string; module: string }[];
    };
    const registered = pack.scenarios.filter(row => row.module === 'src/ux-sim/sim-world/alloc-budget/scenarios.ts');
    expect(registered.length).toBeGreaterThan(0); // Source: #40655 registers alloc-budget scenarios; an empty manifest would make the replay vacuous.
    expect(simWorldScenarios.map(row => row.id).sort()).toEqual(registered.map(row => row.id).sort());
    for (const scenario of simWorldScenarios) {
      for (const engine of ['legacy', 'graph'] as const) {
        const universeRoot = mkdtempSync(join(tmpdir(), `budget-meter-${scenario.id}-`));
        temps.push(universeRoot);
        const recorder = { event: () => {} };
        const base = { world: 'alloc-budget', scenarioId: scenario.id, seed: 1, engine, universeRoot, recorder };
        const devices = new Map<string, unknown>();
        for (const def of simWorldDevices) devices.set(def.id, await def.create(base as never));
        const ctx = { ...base, device: <T>(id: string) => devices.get(id) as T, random: seededRandom(1) } as unknown as SimWorldScenarioContext;
        expect(await scenario.run(ctx)).toEqual({ ok: true });
      }
    }
  }, 30_000); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (registered scenarios x both engines)

  test('source-copy ratchet: evaluateBudget(EvaluateBudgetOpts) implementation exists ONLY in src/kit/budget-meter/index.ts', () => {
    const srcRoot = join(import.meta.dir, '..', '..');
    const definers: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === 'fixtures') continue;
          walk(full);
          continue;
        }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        const text = readFileSync(full, 'utf8');
        if (/\bfunction\s+evaluateBudget\s*\(\s*opts\s*:\s*EvaluateBudgetOpts/u.test(text)) {
          definers.push(relative(srcRoot, full));
        }
      }
    };
    walk(srcRoot);
    expect(definers).toEqual(['kit/budget-meter/index.ts']);
  });
});
