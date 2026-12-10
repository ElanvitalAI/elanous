import { expect, test } from 'bun:test';
import type { Fact } from '../../fed-state/ledger.js';
import { handUsageEvents } from '../../fed-state/work-event.js';
import { tickFrom, openedHands } from './index.js';
import { factsWithCarryover } from './carryover.js';
import { HandPoolWorld, COST, iso, policy } from '../../ux-sim/sim-world/supervisors/hand-pool-scale.js';

test('midnight simulation: three prior-day hands still running consume today budget and prevent growth', () => {
  const midnight = new Date(2026, 10, 29).getTime();
  const now = midnight + 20 * 3_600_000;
  // 25 hands at 20:00: 3 opened yesterday 23:00 (20 h today) ⊕ 22 opened 00:00 (20 h) × $1.5 = $90 + $660 = $750 spent ·
  // the burn to midnight (4 h × $1.5 = $6 a hand) for 25 WORKING hands = $150 → $900 committed + one hand > the $900 day budget.
  // Without the carry-over the 3 vanish: $363 + 22 × $6 = $495 → room for more → +4 (one step).
  const w = new HandPoolWorld(0, now);
  for (let i = 0; i < 25; i++) w.addHand('working', `C-${i}`); // all 25 WORKING → each burns to midnight (pace projection)
  const seats = [...w.hands.keys()];
  for (const [i, seat] of seats.entries()) w.facts.push({ ts: iso(i < 3 ? midnight - 3_600_000 : midnight), type: 'hand', state: 'opened', seat, ref: `pane-${seat}`, source: 'hand-pool' });
  for (const minutes of [15, 10, 5, 0]) { w.now = now - minutes * 60_000; w.demand(100); }
  const since = midnight;
  const facts = factsWithCarryover(w.facts, since);
  // The day budget is pinned (not the live YAML value — 대표 raises it · 12-10 21:0x 900 → 1200): $900 = the scene's arithmetic above.
  const input = { now, policy: { ...policy, budgetUsdPerDay: 900 }, costPerHandHourUsd: COST, pool: [...w.hands.values()] };
  const plan = tickFrom({ ...input, facts, events: handUsageEvents(facts) }).plan;
  expect(plan.spentTodayUsd).toBe(750);
  expect(plan.up).toBe(0);
  expect(plan.blocked).toBe('budget');
  const truncated = w.facts.filter((f) => Date.parse(f.ts!) >= since);
  expect(tickFrom({ ...input, facts: truncated, events: handUsageEvents(truncated) }).plan.up).toBe(4);
});

test('carryover preserves failures, matches later close and excludes old closed lifetimes', () => {
  const row = (ts: string, state: string, seat: string): Fact => ({ ts, type: 'hand', state, seat, source: 'hand-pool' });
  const facts = [row('2026-11-28T21:00:00Z','opened','HAND-01'), row('2026-11-28T21:01:00Z','first-turn-failed','HAND-01'), row('2026-11-28T21:02:00Z','opened','HAND-02'), row('2026-11-28T21:03:00Z','closed','HAND-02'), row('2026-11-29T01:00:00Z','closed','HAND-01')];
  const opens = openedHands(factsWithCarryover(facts, Date.parse('2026-11-29T00:00:00Z')));
  expect(opens).toHaveLength(1);
  expect(opens[0]?.firstTurnFailed).toBe(true);
  expect(opens[0]?.closedAt).toBe(Date.parse('2026-11-29T01:00:00Z'));
});
