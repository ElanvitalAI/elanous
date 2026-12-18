// SIM-WORLD supervisors · HAND-BUDGET-PER-PROVIDER-COST (p0 · 대표 12-10 23:0x «$1200 = 실제 과금 예산 · 구독 손 = $0»).
// S: the guardian's hand pool priced every hand-hour at one lane rate · C: 12-10 22:50 KST «$1283 > $1200» blocked every up while
// the pool was subscription hands (codex · grok) with 0 measured API spend · Q/A: the opened row carries the door's provider and
// the day budget prices each hand at the policy's provider rate (graphs/policies/burst-actuators.yaml hand_pool.
// provider_usd_per_hand_hour) — subscription 0 · unknown / unlisted / old rows = the lane rate.
// Scene = the live measure (measureHandPool: the shipped policy ⊕ the rhythm lane rate ⊕ the LLM catalog) over a synthetic
// fed-state ledger file in a temp dir (U1 · the test universe — the operating ledger is never touched). Only the outside is fake:
// the pool rows (els) and the clock. LLM 0 · no ssh · no mail.
//   C1  25 subscription hands open 20 h (provider on the row) → spent 0 · no budget block · up > 0
//   C1b the same with 5 billed hands → only the billed hand-hours are summed (× lane rate) · a tight budget still blocks
//   E1  the same 25 rows without a provider and no observed model → the lane rate (the 12-10 RED) · an observed model the catalog
//       names on one subscription provider prices the old row at $0
//   E2  HAND-BUDGET-PROVIDER-ALIAS-MISCOUNT (12-18 18:2x · $1743 «spent» · 착지 21→8/h): the old rows observed on a model the
//       catalog routes on a subscription AND a credit route (terra · opus — every live hand model) → $0 · the same rows observed
//       on that model's credit route name → the lane rate
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fact } from '../../../fed-state/ledger.js';
import { catalogProviderOfModel, liveHandCostPerHour, measureHandPool } from '../../../kit/hand-pool-scale/live.js';
import type { PoolHand } from '../../../kit/hand-pool-scale/index.js';
import { loadLlmCatalog } from '../../../kit/resource-facts/llm-catalog.js';
import type { SimWorldScenario } from '../types.js';
import { iso, policy } from './hand-pool-scale.js';

const H = 3_600_000; // 출처: one hour in ms (scenario clock unit)
const N = 25; // 출처: R-TST36 — the goal's repro (25 hands · 20 h)
const BILLED = 'scene-billed-provider'; // 출처: R-TST36 — a provider the policy table does not list

/** A model id the catalog routes only through one subscription provider the policy prices at $0 (read, not named here). */
function subscriptionOnlyModel(rates: Readonly<Record<string, number>>): string | undefined {
  const cat = loadLlmCatalog();
  const of = catalogProviderOfModel(cat);
  return cat.models.map((m) => m.id).find((id) => { const p = of(id); return p !== undefined && rates[p] === 0; });
}

/** A catalog model with a subscription route and a credit route (the 12-18 shape) and the name of one of its credit routes. */
function mixedBillingModel(): { model: string; credit: string } | undefined {
  const m = loadLlmCatalog().models.find((x) => x.routes.some((r) => r.billing === 'subscription') && x.routes.some((r) => r.billing === 'credit'));
  const credit = m?.routes.find((r) => r.billing === 'credit')?.name;
  return m && credit ? { model: m.id, credit } : undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-BUDGET-PER-PROVIDER-COST',
  title: 'Subscription hands cost $0 against the hand day budget; billed and unknown hands keep the lane rate',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-hand-budget-provider-'));
    try {
      const rates = policy.providerUsdPerHandHour ?? {};
      const sub = Object.entries(rates).find(([, v]) => v === 0)?.[0];
      const model = subscriptionOnlyModel(rates);
      if (!sub || !model) return { ok: false, reason: 'policy lists no $0 provider or catalog has no subscription-only model', diff: JSON.stringify({ sub, model }) };
      const lane = await liveHandCostPerHour();
      const midnight = new Date(2026, 11, 10).getTime();
      const now = midnight + (20 + Math.floor(ctx.random() * 3)) * H; // seeded: 20–22 h — the outcome must not move
      const hours = (now - midnight) / H;
      const run = async (name: string, providers: ReadonlyArray<string | undefined>, observed?: string) => {
        const seats = providers.map((_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
        const rows: Fact[] = seats.map((seat, i) => ({ ts: iso(midnight), type: 'hand', state: 'opened', seat, ref: `pane-${seat}`, source: 'hand-pool', ...(providers[i] ? { provider: providers[i] } : {}) }));
        for (const m of [15, 10, 5, 0]) rows.push({ ts: iso(now - m * 60_000), type: 'hand', state: 'demand', ready: 400, idle: 0, hands: seats.length, source: 'dsp' });
        const ledger = join(dir, `${name}.jsonl`);
        writeFileSync(ledger, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
        const pool: PoolHand[] = seats.map((seat, i) => ({ seat, home: 'TC', state: 'working', cell: `C-${i}`, since: midnight, ...(observed ? { model: observed } : {}) }));
        return (await measureHandPool({ now, ledger, stateRoot: dir, pool, implCap: null })).plan;
      };
      const subs = await run('subs', Array(N).fill(sub));
      const mixed = await run('mixed', [...Array(N - 5).fill(sub), ...Array(5).fill(BILLED)]);
      const old = await run('old', Array(N).fill(undefined));
      const oldObserved = await run('old-observed', Array(N).fill(undefined), model);
      const both = mixedBillingModel();
      if (!both) return { ok: false, reason: 'catalog has no model on both a subscription and a credit route', diff: '{}' };
      const oldMixed = await run('old-mixed', Array(N).fill(undefined), both.model);
      const oldCredit = await run('old-credit', Array(N).fill(undefined), both.credit);
      const round2 = (n: number) => Math.round(n * 100) / 100;
      const observed = { sub, model, lane, hours, subs, mixed: mixed.spentTodayUsd, old: old.spentTodayUsd, oldObserved: oldObserved.spentTodayUsd,
        both, oldMixed: { spent: oldMixed.spentTodayUsd, blocked: oldMixed.blocked, up: oldMixed.up }, oldCredit: oldCredit.spentTodayUsd };
      ctx.recorder.event('sup:hand-budget-per-provider-cost', observed);
      if (subs.spentTodayUsd !== 0 || subs.blocked !== undefined || subs.up <= 0) return { ok: false, reason: 'C1 subscription hands still charged or blocked', diff: JSON.stringify(observed) };
      if (mixed.spentTodayUsd !== round2(5 * hours * lane)) return { ok: false, reason: 'C1b billed hands not summed at the lane rate', diff: JSON.stringify(observed) };
      if (old.spentTodayUsd !== round2(N * hours * lane)) return { ok: false, reason: 'E1 old rows not at the lane rate', diff: JSON.stringify(observed) };
      if (oldObserved.spentTodayUsd !== 0) return { ok: false, reason: 'E1 observed subscription model did not price the old row at $0', diff: JSON.stringify(observed) };
      if (oldMixed.spentTodayUsd !== 0 || oldMixed.blocked !== undefined || oldMixed.up <= 0) return { ok: false, reason: 'E2 a subscription+credit model still priced at the lane rate (12-18 miscount)', diff: JSON.stringify(observed) };
      if (oldCredit.spentTodayUsd !== round2(N * hours * lane)) return { ok: false, reason: 'E2 a named credit route not at the lane rate', diff: JSON.stringify(observed) };
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
