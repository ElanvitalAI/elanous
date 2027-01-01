import { expect, test } from 'bun:test';
import { createScreenEntryService } from './screen-entry.js';

test('the approved independent plan is visible and unavailable execution fails closed', async () => {
  const screen = createScreenEntryService({ platform: () => 'darwin' });
  const ctx = { sessionId: 'independent-plan', isLocalDesktop: true, isOperator: true };
  const request = { app: 'Notes', say: 'Independently: Windows make a table; Mac write a note' };
  const plan = await screen.prepare(ctx, request);
  if (!plan.ok) throw Error(plan.message);
  expect(plan.parts).toEqual([
    { computer: 'windows', words: 'Independently: Windows make a table;', usesResultOf: null },
    { computer: 'mac', words: 'Mac write a note', usesResultOf: null },
  ]);
  const approved = { ...request, approvalId: plan.approvalId, planHash: plan.planHash };
  expect(await screen.run(ctx, approved)).toMatchObject({ ok: false, reason: 'handoff_unavailable' });
  expect(await screen.run(ctx, approved)).toMatchObject({ ok: false, reason: 'approval_invalid' });
});
