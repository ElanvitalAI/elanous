import { expect, test } from 'bun:test';
import { creditsFromKey } from '../../../kit/resource-facts/key-spend.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './paid-cap-sees-key-spend.js';

test('PAID-CAP-SEES-KEY-SPEND · the limit holds on the key count, comes back by itself, and tells once when nothing can be read', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});

test('the key counter: both days are counted and the larger one is used', () => {
  const first = creditsFromKey({ day: 'd1', startBalance: 9, balance: 5, spent: 4 }, 10, 'd1', new Date('2026-12-23T23:00:00Z'));
  expect([first.spent, first.balance]).toEqual([10, 5]);                                   // the balance and the key saw the same calls: not added up
  const reset = creditsFromKey(first, 3, 'd1', new Date('2026-12-24T00:10:00Z'));
  expect([reset.spent, reset.key!.sinceMidnight]).toEqual([13, 13]);                       // its day began again, ours goes on
  const nextDay = creditsFromKey(reset, 8, 'd2', new Date('2026-12-24T15:10:00Z'));
  expect([nextDay.spent, nextDay.key!.sinceMidnight]).toEqual([8, 5]);                     // ours began again, its day goes on
  const otherKey = creditsFromKey(nextDay, 1, 'd2', new Date('2026-12-24T15:20:00Z'));
  expect(otherKey.key!.sinceMidnight).toBe(6);                                             // a counter that fell is another key
});
