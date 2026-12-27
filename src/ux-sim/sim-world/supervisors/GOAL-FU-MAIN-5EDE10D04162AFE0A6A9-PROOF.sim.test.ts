import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { hasMutationAnchor, simWorldScenarios } from './GOAL-FU-MAIN-5EDE10D04162AFE0A6A9-PROOF.js';

test('real WSL test compiles and runs; removing readProduct reproduces the missing readProduct diagnostic', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{ diagnostics: 0, removedReadProduct: 'TS2345: missing readProduct', testPass: 1, testFail: 0 }]);
}, 120_000);

test('refuses an absent or ambiguous mutation anchor', () => {
  const marker = "readProduct: () => { throw new Error('Unexpected product read'); }, ";
  expect(hasMutationAnchor('')).toBe(false);
  expect(hasMutationAnchor(marker + marker)).toBe(false);
  expect(hasMutationAnchor(marker)).toBe(true);
});
