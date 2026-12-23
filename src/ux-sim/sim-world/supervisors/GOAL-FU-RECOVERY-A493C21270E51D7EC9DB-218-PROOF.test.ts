import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-A493C21270E51D7EC9DB-218-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-A493C21270E51D7EC9DB-218-PROOF', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30000);
