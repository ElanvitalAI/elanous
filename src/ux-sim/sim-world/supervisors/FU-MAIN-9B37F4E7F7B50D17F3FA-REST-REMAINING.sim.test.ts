import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FU-MAIN-9B37F4E7F7B50D17F3FA-REST-REMAINING.js';

test('ledger-backed spot floor and prior routing are preserved', async () => {
  const events: unknown[] = [];
  const ctx = { universeRoot: tmpdir(), recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{ small: 'finding', bigger: 'ok', priorRouting: 'preserved' }]);
});
