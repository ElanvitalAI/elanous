import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-C9A0AE43A369D4B5DDB6-1898-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-C9A0AE43A369D4B5DDB6-1898-PROOF', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30000);
