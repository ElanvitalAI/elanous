import { expect, test } from 'bun:test';
import { createScreenEntryService } from './screen-entry.js';

const call = { sessionId: 'owner', isLocalDesktop: true, isOperator: true };
test('desktop stop requires an affirmative confirmation', async () => {
  for (const answer of [{ stopped: false }, { stopped: false, unsure: true as const }]) {
    const service = createScreenEntryService({ stopHand: () => {}, stopApp: async () => answer });
    expect(await service.stop(call)).toMatchObject({ ok: false, reason: 'stop_unconfirmed' });
  }
  const rejected = createScreenEntryService({ stopHand: () => {}, stopApp: async () => { throw new Error('offline'); } });
  expect(await rejected.stop(call)).toMatchObject({ ok: false, reason: 'stop_unconfirmed' });
  const confirmed = createScreenEntryService({ stopHand: () => {}, stopApp: async () => ({ stopped: true }) });
  expect(await confirmed.stop(call)).toEqual({ ok: true, stopped: true });
});
