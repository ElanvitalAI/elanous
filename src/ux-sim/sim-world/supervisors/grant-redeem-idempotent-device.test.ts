import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './grant-redeem-idempotent-device.js';

test('same code and device retains its seat in the real relay and test-universe CLI', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['redeem-invariants', 'test-universe-cli']);
}, 120000);
