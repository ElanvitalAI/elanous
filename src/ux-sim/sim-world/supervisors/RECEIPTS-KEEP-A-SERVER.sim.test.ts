import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './RECEIPTS-KEEP-A-SERVER.js';

test(simWorldScenarios[0]!.title, async () => {
  const ctx = { universeRoot: '/nonexistent', seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 120_000);
