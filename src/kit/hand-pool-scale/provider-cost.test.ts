// HAND-BUDGET-PER-PROVIDER-COST — the day budget counts only billed hand-hours (대표 12-10 23:0x «$1200 = 실제 과금 예산 · 구독 손 =
// $0»). The policy is the shipped YAML (graphs/policies/burst-actuators.yaml) — provider names come from its table, never from here.
import { describe, expect, test } from 'bun:test';
import type { Fact } from '../../fed-state/ledger.js';
import { handUsageEvents } from '../../fed-state/work-event.js';
import { HandPoolWorld, COST, iso, policy } from '../../ux-sim/sim-world/supervisors/hand-pool-scale.js';
import { applyHandPoolPlan } from './apply.js';
import { catalogProviderOfModel } from './live.js';
import { loadLlmCatalog } from '../resource-facts/llm-catalog.js';
import { handHourRate, openedHands, parseHandPoolScalePolicy, settleOpened, spentTodayUsd, tickFrom } from './index.js';

const rates = policy.providerUsdPerHandHour ?? {};
const SUB = Object.entries(rates).find(([, v]) => v === 0)?.[0] ?? '';
// 출처: R-TST36 — a scene-only provider name the policy table does not list (= a billed provider at the lane rate).
const BILLED = 'scene-billed-provider';
const H = 3_600_000;

/** n WORKING hands opened at `openedAt` (provider per hand), demand sustained to `now` (ready ≫ idle). */
function world(now: number, openedAt: number, providers: ReadonlyArray<string | undefined>): HandPoolWorld {
  const w = new HandPoolWorld(0, now);
  for (let i = 0; i < providers.length; i++) w.addHand('working', `C-${i}`);
  for (const [i, seat] of [...w.hands.keys()].entries()) {
    const provider = providers[i];
    w.facts.push({ ts: iso(openedAt), type: 'hand', state: 'opened', seat, ref: `pane-${seat}`, source: 'hand-pool', ...(provider ? { provider } : {}) });
  }
  for (const minutes of [15, 10, 5, 0]) { w.now = now - minutes * 60_000; w.demand(400); }
  return w;
}
const tick = (w: HandPoolWorld, budget = policy.budgetUsdPerDay) =>
  tickFrom({ now: w.now, policy: { ...policy, budgetUsdPerDay: budget }, costPerHandHourUsd: COST, facts: w.facts, events: handUsageEvents(w.facts), pool: [...w.hands.values()] });

describe('HAND-BUDGET-PER-PROVIDER-COST', () => {
  const midnight = new Date(2026, 11, 10).getTime();
  const now = midnight + 20 * H;

  test('the shipped policy lists at least one subscription provider at $0', () => {
    expect(SUB).not.toBe('');
    expect(rates[BILLED]).toBeUndefined();
  });

  test('RED before → GREEN: 25 subscription hands open 20 h → spent 0 · no budget block · up > 0', () => {
    const subs = tick(world(now, midnight, Array(25).fill(SUB)), 25 * 24 * COST).plan;
    expect(subs.spentTodayUsd).toBe(0);
    expect(subs.blocked).toBeUndefined();
    expect(subs.up).toBeGreaterThan(0);
    expect(subs.why).toContain('구독 손 25 = $0');
    // The same ledger without providers = the old single rate (the 12-10 RED): 25 × 20 h × lane rate · blocked budget.
    // Budget pinned at the 12-10 scale of the arithmetic: 25 × 20 h × lane rate spent + 25 × 4 h burn to midnight = the budget.
    const old = tick(world(now, midnight, Array(25).fill(undefined)), 25 * 24 * COST).plan;
    expect(old.spentTodayUsd).toBe(25 * 20 * COST);
    expect(old.blocked).toBe('budget');
  });

  test('billed hands are summed at their rate — over the budget still blocks', () => {
    const mixed = tick(world(now, midnight, [...Array(20).fill(SUB), ...Array(5).fill(BILLED)])).plan;
    expect(mixed.spentTodayUsd).toBe(5 * 20 * COST);
    // Budget pinned under the billed projection (5 billed × 24 h × lane rate) → blocked budget as before.
    const tight = tick(world(now, midnight, [...Array(20).fill(SUB), ...Array(5).fill(BILLED)]), 5 * 24 * COST).plan;
    expect(tight.blocked).toBe('budget');
    expect(tight.up).toBe(0);
  });

  test('old rows without a provider and unlisted providers stay at the lane rate', () => {
    expect(handHourRate({}, COST, rates)).toBe(COST);
    expect(handHourRate({ provider: BILLED }, COST, rates)).toBe(COST);
    expect(handHourRate({ provider: SUB.toUpperCase() }, COST, rates)).toBe(0);
    const o = [{ seat: 'HAND-01', pane: 'p', at: midnight }, { seat: 'HAND-02', pane: 'q', at: midnight, provider: SUB }];
    expect(spentTodayUsd(o, now, COST, rates)).toBe(20 * COST);
    expect(spentTodayUsd(o, now, COST)).toBe(40 * COST);
  });

  test('a row without a provider takes the one its live pane model names (unambiguous only)', () => {
    const opened = [{ seat: 'HAND-01', pane: 'p', at: midnight }, { seat: 'HAND-02', pane: 'q', at: midnight }, { seat: 'HAND-03', pane: 'r', at: midnight, provider: BILLED }];
    const pool = [{ seat: 'HAND-01', home: 'TC', state: 'working' as const, model: 'm-sub' }, { seat: 'HAND-02', home: 'TC', state: 'working' as const, model: 'm-both' },
      { seat: 'HAND-03', home: 'TC', state: 'working' as const, model: 'm-sub' }];
    const byModel = (m: string) => (m === 'm-sub' ? SUB : undefined);
    const s = settleOpened(opened, pool, byModel);
    expect(s.map((o) => o.provider)).toEqual([SUB, undefined, BILLED]);
  });

  test('the door provider lands on the opened row', async () => {
    const w = world(now, midnight, Array(25).fill(SUB));
    const t = tick(w);
    expect(t.plan.up).toBeGreaterThan(0);
    const recorded: Fact[] = [];
    await applyHandPoolPlan(t, {
      firstTurn: () => true, close: async () => {}, paneOf: async () => undefined, postIncident: () => 0,
      open: async (count) => ({ units: Array.from({ length: count }, (_, i) => ({ id: `pane-N${i}`, host: `HAND-9${i}`, ...(i === 0 ? { provider: SUB } : {}) })) }),
      record: (f) => { recorded.push(f); return true; },
    }, { now });
    const rows = openedHands(recorded);
    expect(rows[0]?.provider).toBe(SUB);
    expect(rows.slice(1).every((o) => o.provider === undefined)).toBe(true);
  });

  test('HAND-BUDGET-PROVIDER-ALIAS-MISCOUNT: a model on subscription AND credit routes (the shipped catalog) → its subscription provider · $0', () => {
    const cat = loadLlmCatalog();
    const of = catalogProviderOfModel(cat);
    // Every catalog model that has a subscription route and a credit route (12-18: terra · luna · opus — all live hand models).
    const mixed = cat.models.filter((m) => m.routes.some((r) => r.billing === 'subscription') && m.routes.some((r) => r.billing === 'credit'));
    expect(mixed.length).toBeGreaterThan(0);
    for (const m of mixed) {
      const p = of(m.id);
      expect(m.routes.find((r) => r.provider === p)?.billing).toBe('subscription');
      expect(handHourRate({ provider: p }, COST, rates)).toBe(0);
      // A credit route stays billed when named (its route name · its own wire id) — the lane rate.
      for (const r of m.routes.filter((x) => x.billing === 'credit')) {
        expect(of(r.name)).toBe(r.provider);
        if (r.modelId !== m.id) expect(of(r.modelId)).toBe(r.provider);
        expect(handHourRate({ provider: of(r.name) }, COST, rates)).toBe(COST);
      }
      // `<provider>:<model>` (the seat model door's id) → that provider.
      const sub = m.routes.find((r) => r.billing === 'subscription')!;
      expect(of(`${sub.provider}:${m.id}`)).toBe(sub.provider);
    }
    expect(of('scene-unknown-model')).toBeUndefined();
    expect(handHourRate({ provider: `${SUB}:scene-model` }, COST, rates)).toBe(0);
    expect(handHourRate({ provider: `${BILLED}:scene-model` }, COST, rates)).toBe(COST);
  });

  test('policy: a bad rate throws · absent table = {}', () => {
    const doc = (table: unknown) => ({ pressure_targets: { ready_per_hand_default: 2 }, lanes: { hands: { readback_min: 20 } },
      hand_pool: { sustain_up_min: 12, sample_max_age_min: 12, step: 4, low_util_window_min: 60, low_util_max: 0.1, min_hands: 2, max_hands: 30,
        budget_usd_per_day: 1, quarantine_h: 6, working_without_cell_min: 15, incident_every_min: 60, ...(table === undefined ? {} : { provider_usd_per_hand_hour: table }) } });
    expect(parseHandPoolScalePolicy(doc(undefined)).providerUsdPerHandHour).toEqual({});
    expect(() => parseHandPoolScalePolicy(doc({ x: -1 }))).toThrow('provider_usd_per_hand_hour.x');
    expect(() => parseHandPoolScalePolicy(doc([1]))).toThrow('provider_usd_per_hand_hour');
  });
});
