// HAND-POOL-FTF-BY-PANE (12-10 22:2x KST · live: HAND-04 panes pb31e4f88 · paaf844bb · pe0dd805b — 34 first-turn-failed rows in
// 3 h, impl stage losses 86 % → cap 8 → 1): a first-turn-failed / closed row with a pane ref belongs to THAT pane, not the
// seat's newest open pane — so each failed pane is checked once and never re-counted as a new loss.
import { expect, test } from 'bun:test';
import type { Fact } from '../../fed-state/ledger.js';
import { openedHands } from './index.js';

const row = (ts: string, state: string, ref: string): Fact => ({ ts, type: 'hand', seat: 'HAND-04', state, ref, source: 'hand-pool' } as Fact);

test('three panes on one seat: each first-turn-failed row flags its own pane (none left for a re-check)', () => {
  const facts = [
    row('2026-12-09T22:47:27Z', 'opened', 'pb31e4f88'),
    row('2026-12-09T23:17:37Z', 'opened', 'paaf844bb'),
    row('2026-12-10T12:00:41Z', 'opened', 'pe0dd805b'),
    row('2026-12-10T13:01:04Z', 'first-turn-failed', 'pb31e4f88'),
    row('2026-12-10T13:01:04Z', 'first-turn-failed', 'paaf844bb'),
    row('2026-12-10T13:01:04Z', 'first-turn-failed', 'pe0dd805b'),
  ];
  const opens = openedHands(facts);
  expect(opens.map((o) => [o.pane, o.firstTurnFailed === true])).toEqual([['pb31e4f88', true], ['paaf844bb', true], ['pe0dd805b', true]]);
});

test('a close row with a pane ref closes that pane only · a row without a ref keeps the seat rule', () => {
  const facts = [
    row('2026-12-10T10:00:00Z', 'opened', 'pA'),
    row('2026-12-10T10:10:00Z', 'opened', 'pB'),
    row('2026-12-10T10:20:00Z', 'closed', 'pA'),
  ];
  const opens = openedHands(facts);
  expect(opens.map((o) => [o.pane, o.closedAt !== undefined])).toEqual([['pA', true], ['pB', false]]);
  const noRef = openedHands([...facts.slice(0, 2), { ts: '2026-12-10T10:20:00Z', type: 'hand', seat: 'HAND-04', state: 'closed', source: 'hand-pool' } as Fact]);
  expect(noRef.map((o) => [o.pane, o.closedAt !== undefined])).toEqual([['pA', false], ['pB', true]]);
});
