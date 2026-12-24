import { join } from 'node:path';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { busPost, readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48464', title: 'A failed commitment post survives to the next inbox tick',
  async run(ctx) {
    const failures: string[] = [];
    for (const name of ['C1', 'E1', 'U1'] as const) {
      for (const failFirst of [true, false]) {
        const dir = join(ctx.universeRoot, `${name}-${failFirst}`);
        const { mkdirSync } = await import('node:fs');
        mkdirSync(dir, { recursive: true });
        const db = join(dir, 'messages.db');
        let store = new MsgStore(db);
        const id = store.post({ from: 'OP', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true,
          deadlineAt: new Date(Date.now() + 3600000).toISOString(), body: '열차 대기 PR 처리' }).id;
        let calls = 0, voices = 0;
        const bus = (item: Parameters<typeof busPost>[1], space: string) => {
          calls++;
          if (failFirst && calls === 1) throw new Error('bus unavailable');
          const result = busPost(dir, item, { space });
          return result.kind === 'posted' ? result.entry.id : result.id;
        };
        const tick = () => answerOwnInbox({ address: 'TRAIN-MANAGER', store, l0: 'OP', now: new Date(),
          voice: async () => { voices++; return { reply: '처리한다', refs: [], folded: false }; }, bus });
        await tick();
        store.close();
        store = new MsgStore(db);
        await tick();
        const rows = readBus(dir, 'OP').filter(row => row.type === 'commitment' && row.refs.includes(`msg:${id}`));
        const replies = store.listReplies(id).filter(m => m.from === 'TRAIN-MANAGER');
        if (rows.length !== 1 || replies.length !== 1 || voices !== 1 || calls !== (failFirst ? 2 : 1))
          failures.push(`${name}: expected ${failFirst ? 'failed then retried' : 'ordinary'} bus calls=${failFirst ? 2 : 1}, commitments=1, threaded replies=1, voice=1; observed calls=${calls}, commitments=${rows.length}, replies=${replies.length}, voice=${voices}`);
        store.close();
      }
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
