import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49412', title: 'Every lever ref is checked before the guardian acts',
  async run(ctx) {
    const failures: string[] = [];
    const good = 'lever:rail-downgrade-guard', bad = 'lever:not-registered';
    for (const [name, refs, needsAck, expectedCalls, rejected] of [
      ['C1', [good, bad], false, 0, true],
      ['E1', [bad], false, 0, true],
      ['U1', [good], false, 1, false],
      ['mixed-reverse', [bad, good], false, 0, true],
      ['mixed-ack', [good, bad], true, 0, true],
    ] as const) {
      const db = join(ctx.universeRoot, `${name}.db`);
      const store = new MsgStore(db);
      const id = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', intent: 'request', needsAck, body: 'Pull the rail lever', refs: [...refs] }).id;
      store.close();
      const calls: string[][] = []; let voices = 0;
      const result = await liveOwnInboxPass('guardian', { stateRoot: ctx.universeRoot, now: new Date(), answerOnly: true,
        fallback: { address: 'GUARDIAN', l0: 'OP' },
        voice: async () => { voices++; return { reply: 'voice', refs: [], folded: false }; },
        doorPorts: { run: async argv => { calls.push([...argv]); return { status: 'done', rc: 0, out: 'done', line: 'done' }; }, card: () => null },
        openStore: () => { const s = new MsgStore(db); return { store: s, close: () => s.close() }; },
      });
      const check = new MsgStore(db);
      const replies = check.db.query('SELECT body FROM msg_messages WHERE reply_to = ? AND sender = ?').all(id, 'GUARDIAN') as { body: string }[];
      check.close();
      const reply = replies[0]?.body ?? '';
      const replyOk = rejected ? reply.includes('No action door') && reply.includes(bad) : reply.includes('rail-downgrade-guard') && reply.includes('완료');
      const commandOk = calls.length === expectedCalls && (rejected || calls[0]?.slice(0, 4).join(' ') === 'eln guardian lever rail-downgrade-guard');
      if (!result || !commandOk || replies.length !== 1 || !replyOk || voices !== 0)
        failures.push(`${name}: expected calls=${expectedCalls}, one ${rejected ? 'No action door' : 'rail receipt'} reply and voice=0; observed calls=${calls.length}, replies=${JSON.stringify(replies)}, voice=${voices}, pass=${result !== null}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
