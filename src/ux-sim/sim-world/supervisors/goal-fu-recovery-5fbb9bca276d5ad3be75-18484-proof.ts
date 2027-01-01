import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-5FBB9BCA276D5AD3BE75-18484-PROOF',
  title: 'Virtual PC handover sentence reaches the approved path',
  async run(ctx) {
    let preparations = 0;
    const service = createScreenEntryService({
      platform: () => 'darwin', stateRoot: () => join(ctx.universeRoot, 'state'),
      askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
      guest: { worker: { start: async () => { preparations++; return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } }; } } as never },
    });
    const call = { sessionId: 'scene', isLocalDesktop: true, isOperator: true };
    const result = await service.prepare(call, { app: 'Excel', say: 'On the virtual PC make a table with apples 12 and save it on this Mac' });
    assert.equal(result.ok, true);
    assert.equal('handover' in result && result.handover?.then, 'save');
    assert.equal(preparations, 1);
    const unsafe = await service.prepare(call, { app: 'Excel', say: 'virtual PC make a table, Mac edit it, virtual PC update it, Mac delete it' });
    assert.equal(unsafe.ok, false);
    assert.equal('reason' in unsafe && unsafe.reason, 'unsupported');
    assert.equal(preparations, 1);
    ctx.recorder.event('handover.prepared', { preparations });
    return { ok: true };
  },
}];
