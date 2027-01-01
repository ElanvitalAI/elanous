import assert from 'node:assert/strict';
import { createPhoneRequestService } from '../../../rtcu/multi-os/phone-request.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTH-COMPUTERS-JOBS-CAN-BE-ASKED-FOR',
  title: 'Phone reports a missing Windows computer before work starts',
  async run(ctx) {
    const calls: string[] = [];
    const screen = createScreenEntryService({
      platform: () => 'darwin', stateRoot: () => ctx.universeRoot,
      guest: { worker: { start: async (kind: string) => {
        calls.push(kind);
        return { ok: true, value: { ok: false, message: 'Windows is not available. Nothing was run.' } };
      } } as never },
    });
    const phone = createPhoneRequestService({ screen, isOwnerLocally: () => true });
    const result = await phone.request('owner-phone', {
      app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\sales.xlsx',
    });
    assert.deepEqual(result, { ok: false, reason: 'no_usable_guest', message: 'Windows is not available. Nothing was run.' });
    assert.deepEqual(calls, ['prepare']);
    ctx.recorder.event('desktop.phone-missing-windows', { result });
    return { ok: true };
  },
}];
