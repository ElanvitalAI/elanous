import { join } from 'node:path';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALIAS-SEEN-IS-WRITTEN-LATER',
  title: 'An answered protected alias request recovers its receipt on the next tick',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const now = new Date('2026-12-19T09:00:00Z');
    const open = () => new MsgStore(join(stateRoot, 'mail.db'), {
      now: () => now, addressBook: null, readers: null, cosDoor: null, batonDir: null, incidentStateRoot: null,
    });
    const errors: string[] = [];
    const check = (part: string, what: string, expected: unknown, observed: unknown) => {
      if (expected !== observed) errors.push(`${part} ${what}: expected ${String(expected)}, observed ${String(observed)}`);
    };
    const voiced: number[] = [];
    let failSeen = true;
    let injected = 0;
    const tick = () => withTickBudget(budget('mail', { mail: 10 }, { clock: () => 0 }), () => liveOwnInboxPass('guardian', {
      stateRoot, now, fallback: { address: 'GUARDIAN', l0: 'OP' },
      openStore() {
        const store = open();
        const record = store.recordReceipt.bind(store);
        store.recordReceipt = input => {
          if (failSeen && input.state === 'seen') { injected++; throw new Error('injected seen failure'); }
          return record(input);
        };
        return { store, close: () => store.close() };
      },
      voice: async m => { voiced.push(Number(m.id)); return { reply: 'Capacity checked.', folded: false, refs: [] }; },
    }));
    const store = open();
    try {
      const id = store.post({ from: 'OP', to: 'RES-INFRA', kind: 'request', intent: 'request', refs: ['crown:directive'], body: 'Check capacity?' }, { dedupe: false }).id;
      check('U1', 'original recipient', 'RES-INFRA', store.getMessage(id)?.to);
      const first = await tick();
      check('U1', 'shipped tick answered count', 1, first?.answered);
      check('E1', 'unanswered request offered to voice exactly once', 1, voiced.filter(x => x === id).length);
      check('C1', 'seen failures injected', true, injected > 0);
      check('C1', 'first tick replies', 1, store.listReplies(id).length);
      check('C1', 'first tick alias receipt', null, store.explicitAck('RES-INFRA', id));
      failSeen = false;
      const second = await tick();
      check('U1', 'restart tick answered count', 0, second?.answered);
      check('C1', 'recovered original alias receipt', 'acked', store.explicitAck('RES-INFRA', id));
      check('C1', 'reply count after restart', 1, store.listReplies(id).length);
      check('C1', 'canonical recipient receipt', null, store.explicitAck('GUARDIAN', id));
      check('E1', 'voice calls after restart', 1, voiced.filter(x => x === id).length);
      if (errors.length) return { ok: false, reason: 'receipt recovery', diff: errors.join('\u2028') };
      return { ok: true };
    } finally { store.close(); }
  },
}];