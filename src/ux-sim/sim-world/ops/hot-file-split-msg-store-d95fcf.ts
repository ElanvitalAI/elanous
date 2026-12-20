import { join } from 'node:path';
import { MsgStore, validateMessageEnvelope } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-MSG-STORE-D95FCF',
  title: 'Message store responsibility split',
  async run(ctx) {
    const store = new MsgStore(join(ctx.universeRoot, 'messages.db'), { addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null, readers: null });
    try {
      const envelope = validateMessageEnvelope({ from: 'seat:coo', to: 'seat:cto', body: 'hello', intent: 'custom', refs: ['proof'] });
      const sent = store.post(envelope);
      const read = store.getMessage(sent.id);
      let error = '';
      try { store.post({ from: 'group:ops', to: 'TC', body: 'no' }); } catch (e) { error = (e as Error).message; }
      const actual = { from: read?.from, to: read?.to, body: read?.body, intent: read?.intent, refs: read?.refs, error };
      ctx.recorder.event('store-roundtrip', actual);
      return JSON.stringify(actual) === JSON.stringify({ from: 'OP', to: 'TC', body: 'hello', intent: 'info', refs: ['proof', 'intent:custom'], error: 'sender must be a seat' })
        ? { ok: true } : { ok: false, diff: `Unexpected store behavior: ${JSON.stringify(actual)}` };
    } finally { store.close(); }
  },
}];
