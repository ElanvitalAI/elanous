import type { Fact } from '../../fed-state/ledger.js';
import { HAND_POOL_SOURCE, openedHands } from './index.js';

/** Keep normal window facts, plus open lifetimes that began before the window. */
export function factsWithCarryover(facts: readonly Fact[], since: number): Fact[] {
  const before = facts.filter((f) => Date.parse(f.ts ?? '') < since);
  const current = facts.filter((f) => Date.parse(f.ts ?? '') >= since);
  const carry = openedHands(before).filter((o) => o.closedAt === undefined);
  return [
    ...carry.flatMap((o): Fact[] => [
      { ts: new Date(o.at).toISOString(), type: 'hand', state: 'opened', seat: o.seat, ref: o.pane, source: HAND_POOL_SOURCE },
      ...(o.firstTurnFailed ? [{ ts: new Date(o.at).toISOString(), type: 'hand' as const, state: 'first-turn-failed', seat: o.seat, source: HAND_POOL_SOURCE }] : []),
    ]),
    ...current,
  ];
}
