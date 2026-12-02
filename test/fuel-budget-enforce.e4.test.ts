// FUEL-BUDGET-ENFORCE (0.4.2 P0) E4 — 수호자 연료관이 하루 예산 초과를 감지만 하고 집행하지 않던 구멍을 닫는다:
// 시간당 소비가 하루 상한 ÷ 24 × 2 를 넘으면 15분 안에 OR 크레딧 강등(credits_deny)과 budget-tight 국면 진입이
// 자동 집행된다(왕관 카드 없음 — YAML 이 묶는 안전 정지). 연료가 회복하면(추세 진정) 원래 정책으로 돌아온다.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../src/kit/resource-facts/llm-accounts.js';
import { latestState, llmAccountDecision, readLlmPolicyEvents, resetLlmDecisionCache, resetAppliedBeats } from '../src/kit/resource-facts/llm-decide.js';
import { setOverride } from '../src/kit/resource-facts/llm-override.js';
import type { JournalRow } from '../src/loop-agent/journal.js';
import type { UsageAccount } from '../src/guardian-agent/fuel.js';
import { runFuelPhase, type FuelPhasePorts, type PhaseCard } from '../src/guardian-agent/fuel-phase-run.js';
import { llmAccountsViewYaml } from '../src/kit/resource-facts/llm-pack.js';

// LLM-ROUTING-POLICY-PACK: the repo pack = graphs/policies/llm/ — its llm-accounts view as one scratch file.
const REPO_PACK_TEXT = (): string => llmAccountsViewYaml();
const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const saved: Record<string, string | undefined> = {};
let dir = '';

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'fuel-budget-e4-'));
  writeFileSync(join(dir, 'pack.yaml'), REPO_PACK_TEXT());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(dir, 'state');
  resetLlmAccountPackCache(); resetLlmDecisionCache(); resetAppliedBeats();
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  rmSync(dir, { recursive: true, force: true });
});

const BASE = Date.now();
const DAY = new Date(BASE).toISOString().slice(0, 10);
const at = (min: number) => new Date(BASE + min * 60_000);

/** A world: codex subscriptions calm (L0), OpenRouter prepaid balance the 연료관 polls. */
function world() {
  const w = {
    used: { team: 10, third: 10, default: 10 } as Record<string, number>,
    orBalance: 260 as number | null, // start: 300 − 40 already spent today (window ≥ 15 min, trend 40/h)
    sent: {} as Record<string, string>,
    cards: [] as Array<{ id: string; card: PhaseCard }>,
    answers: {} as Record<string, { choice: string; human: boolean }>,
    journal: [] as JournalRow[],
    ports(now: Date): FuelPhasePorts {
      return {
        now, day: DAY, sent: { ...w.sent }, mark: (k, v) => { w.sent[k] = v; },
        usage: (): UsageAccount[] => [
          ...Object.entries(w.used).map(([account, usedPercent]) => ({ provider: 'codex', account, usedPercent, status: 'ok' } as UsageAccount)),
          { provider: 'openrouter', account: 'default', usedPercent: 0, leftUsd: w.orBalance ?? 0, status: 'ok' } as UsageAccount,
        ],
        credits: (): Record<string, number | null> => (w.orBalance === null ? {} : { 'openrouter:default': w.orBalance }),
        maintenance: () => false,
        raise: (card) => { const id = `dec-${w.cards.length + 1}`; w.cards.push({ id, card }); return id; },
        decided: (id) => w.answers[id] ?? null,
        journal: (rows) => { w.journal.push(...rows); },
      };
    },
    tick(now: Date) { resetLlmDecisionCache(); return runFuelPhase(w.ports(now)); },
  };
  return w;
}
const phaseNow = () => { resetLlmDecisionCache(); return latestState(readLlmPolicyEvents().events)?.phase ?? 'normal'; };
const paceLevelNow = () => { resetLlmDecisionCache(); return latestState(readLlmPolicyEvents().events)?.levels['openrouter:default:credits:pace']?.level ?? 'L0'; };

describe('FUEL-BUDGET-ENFORCE — 시간당 소비 → 15분 안 강등·BUDGET-TIGHT', () => {
  test('regular five-minute polls accumulate the full 15-minute spend', () => {
    const w = world();
    w.orBalance = 260; w.tick(at(0));
    w.orBalance = 255; w.tick(at(5));
    w.orBalance = 250; w.tick(at(10));
    w.orBalance = 245; w.tick(at(15));
    expect(paceLevelNow()).toBe('L1');
    expect(phaseNow()).toBe('budget-tight');
  });
  test('시간당 소비가 하루 상한 ÷ 24 × 2 를 넘으면 15분 안에 OR credits_deny 와 budget-tight 가 자동 집행된다 (경보 → 감지만이 아니라 집행)', () => {
    const w = world();
    // t+0: 연료관 첫 관측 — 오늘 상한 300 USD · 잔액 260 (이미 40 USD 지출했지만 창 < 15분 → L0, 아직 경보 아님).
    w.orBalance = 260; w.tick(at(0));
    expect(paceLevelNow()).toBe('L0');
    expect(phaseNow()).toBe('normal');
    expect(w.cards).toEqual([]);
    // t+15: 잔액 250 — 창 15분 정확히, 추세 40 USD/h > 300/24×2 = 25 → pace L1 (경보 발화).
    w.orBalance = 250; w.tick(at(15));
    expect(paceLevelNow()).toBe('L1');
    // budget-tight 국면이 자동 진입한다 — the phase rule `openrouter:default:credits:pace>=L1` now holds.
    expect(phaseNow()).toBe('budget-tight');
    // 그 국면의 set.credits false → llm-decide 는 OR 신규 유료 지출을 거부한다 (집행).
    resetLlmDecisionCache();
    const d = llmAccountDecision('e4-fuel-budget');
    expect(d.accounts.find(a => a.provider === 'openrouter' && a.account === 'default')!.credits.value).toBe(false);
    // 국면 전이 원장·일지에 남는다 (관측).
    expect(w.journal.some(j => j.action === 'phase' && j.after === 'budget-tight')).toBe(true);
    expect(w.journal.some(j => j.action === 'level' && j.target === 'openrouter:default:credits:pace' && j.after === 'L1')).toBe(true);
    // 강등은 자동이며 왕관 카드를 올리지 않는다 — YAML 예산이 묶는 안전 정지라 requires_ceo 가 아니다.
    expect(w.cards).toEqual([]);
  });

  test('추세가 진정하면(지출 멈춤) pace L0 → 국면은 디웰 뒤 normal 로 회복 — 실패 후 복구 경로', () => {
    const w = world();
    // 경보 사냥: 15분 창 40 USD/h → pace L1 · budget-tight.
    w.orBalance = 260; w.tick(at(0));
    w.orBalance = 250; w.tick(at(15));
    expect(paceLevelNow()).toBe('L1');
    expect(phaseNow()).toBe('budget-tight');
    // 지출이 멈춘다 — 잔액 고정(250). 창은 마지막 상승(첫 관측 260) 이후로 15분+ 유지된 채 drop 0 → 추세 없음 → L0.
    w.orBalance = 250; w.tick(at(30));
    expect(paceLevelNow()).toBe('L0');
    // 국면은 relaxing 이라 디웰(15분) 뒤 풀린다 — 30분 시점이면 since(t+15)로부터 15분 경과.
    w.tick(at(35));
    expect(phaseNow()).toBe('normal');
    // 회복은 원래 정책으로: OR 신규 유료 지출 다시 허용.
    resetLlmDecisionCache();
    const d = llmAccountDecision('e4-fuel-budget');
    expect(d.accounts.find(a => a.provider === 'openrouter' && a.account === 'default')!.credits.value).toBe(true);
  });
});
