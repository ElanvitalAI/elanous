import { join } from 'node:path';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-ALIAS-REPLY-SEEN-AGAIN',
  title: 'A protected registry alias reply recovers its original receipt on the next pass',
  async run(ctx) {
    const now = new Date('2026-12-19T09:00:00Z');
    const open = () => new MsgStore(join(ctx.universeRoot, 'mail.db'), {
      now: () => now, addressBook: null, readers: null, cosDoor: null, batonDir: null, incidentStateRoot: null,
    });
    const errors: string[] = [];
    const check = (part: string, what: string, expected: unknown, observed: unknown) => {
      if (expected !== observed) errors.push(`${part} ${what}: expected ${String(expected)}, observed ${String(observed)}`);
    };
    let store = open();
    let calls = 0;
    let injected = 0;
    let repliesAtFailure = -1;
    const tick = (noFold: boolean) => withTickBudget(budget('mail', { mail: 10 }, { clock: () => 0 }), () => runOwnInboxPass({
      stateRoot: ctx.universeRoot, address: 'GUARDIAN', store, now, l0: 'OP', noFold, disposeMode: 'off', receptor: false,
      voice: async () => { calls++; return { reply: 'Capacity checked.', folded: false, refs: [] }; },
    }));
    try {
      const id = store.post({ from: 'OP', to: 'RES-INFRA', kind: 'request', intent: 'request', refs: ['crown:directive'], body: 'Check capacity?' }, { dedupe: false }).id;
      const record = store.recordReceipt.bind(store);
      store.recordReceipt = input => {
        if (input.messageId === id && input.state === 'seen' && injected === 0) {
          injected++;
          repliesAtFailure = store.listReplies(id).length;
          throw new Error('injected seen failure');
        }
        return record(input);
      };
      check('U1', 'stored original recipient', 'RES-INFRA', store.getMessage(id)?.to);
      const first = await tick(true);
      check('U1', 'seen failures after reply', 1, injected);
      check('U1', 'replies at seen failure', 1, repliesAtFailure);
      check('U1', 'first pass receipt', null, store.explicitAck('RES-INFRA', id));
      check('E1', 'unanswered request reply count', 1, store.listReplies(id).length);
      check('E1', 'unanswered request voice calls', 1, calls);
      check('E1', 'real pass answered count', 1, first.answered);
      store.close();
      store = open();
      const second = await tick(false);
      check('C1', 'original alias receipt after restart', 'acked', store.explicitAck('RES-INFRA', id));
      check('C1', 'reply count after restart', 1, store.listReplies(id).length);
      check('C1', 'voice calls after restart', 1, calls);
      check('C1', 'canonical recipient receipt', null, store.explicitAck('GUARDIAN', id));
      check('U1', 'real next pass answered count', 0, second.answered);
      if (errors.length) return { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') };
      return { ok: true };
    } finally { store.close(); }
  },
}];
