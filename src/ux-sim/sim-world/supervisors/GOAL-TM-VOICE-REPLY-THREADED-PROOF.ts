// TM-VOICE-REPLY-THREADED — the scene. A real MsgStore ⊕ the real own-inbox door (answerOwnInbox) ⊕ the real reply-debt SQL
// (kit/fleet-audit unansweredMailByRecipient — the AUD «미답» count).
// C1: TC sends TRAIN-MANAGER three requests → one voice turn, one bundled reply on the oldest · every request now has its own
//     threaded reply from TRAIN-MANAGER → TRAIN-MANAGER owes 0 (it owed 2 before: answered, yet unthreaded).
// E1: a one-mail bundle gets no pointer · the pointers are info/no-ack (TC owes nothing back, and TC's own door does not answer
//     them — no ping-pong) · a second tick posts nothing new.
// Probe check: with the pointer rows removed the same SQL counts the debt again (2) — the probe bites.
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { readAcctPolicy, unansweredMailByRecipient } from '../../../kit/fleet-audit/accountability.js';
import { answerOwnInbox, pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TM = 'TRAIN-MANAGER';
const dbOf = (store: MsgStore): Database => (store as unknown as { db: Database }).db;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TM-VOICE-REPLY-THREADED-PROOF',
  title: 'A bundled train-manager answer threads a reply onto every request it answers, so the reply debt clears',
  async run(ctx) {
    const policy = readAcctPolicy().policy;
    if (!policy) return simWorldFailure('null', 'accountability policy unreadable');
    const store = new MsgStore(join(ctx.universeRoot, 'tm-thread', 'msg', 'messages.db'));
    try {
      const later = new Date(Date.now() + (policy.unansweredMail.windowH + 1) * 3_600_000); // every row is past the debt window
      const debt = () => Object.fromEntries(unansweredMailByRecipient(dbOf(store), later, policy));
      const voice = async (m: { id: number | string }) => ({ reply: `열차 답 ${m.id}`, refs: [], folded: false });
      const asks = [1, 2, 3].map(i => store.post({ from: 'TC', to: TM, kind: 'request', intent: 'request', body: `열차 질문 ${i}` }).id);
      const solo = store.post({ from: 'RUN-DOCTOR', to: TM, kind: 'request', intent: 'request', body: '단독 질문' }).id;
      const first = await answerOwnInbox({ address: TM, store, l0: 'OP', now: new Date(), voice });
      const threaded = Object.fromEntries([...asks, solo].map(id => [id, store.listReplies(id).filter(r => r.from === TM).length]));
      const pointers = asks.slice(1).flatMap(id => store.listReplies(id).filter(r => r.from === TM))
        .map(r => ({ intent: r.intent ?? null, refsBundled: (r.refs ?? []).length === 2 }));
      const afterDebt = debt();
      const tcOwnPending = pendingOwnMail(store, 'TC', Date.now()).length;
      const second = await answerOwnInbox({ address: TM, store, l0: 'OP', now: new Date(), voice: async () => { throw new Error('nothing left to voice'); } });
      // M1: fail a real pointer INSERT, then retry the lone remaining request without another voice turn.
      const request = (body: string) => store.post({ from: 'TC', to: TM, kind: 'request', intent: 'request', body }).id;
      const anchor = request('First request');
      const missing = request('Retry this pointer');
      const sibling = request('Successful pointer');
      let turns = 0;
      const tick = () => answerOwnInbox({ address: TM, store, l0: 'OP', now: new Date(),
        voice: async m => { turns++; return voice(m); } });
      const pending = () => pendingOwnMail(store, TM, Date.now()).map(m => m.id);
      dbOf(store).exec(`CREATE TEMP TRIGGER fail_pointer BEFORE INSERT ON msg_messages
        WHEN NEW.reply_to = ${missing} BEGIN SELECT RAISE(ABORT, 'pointer unavailable'); END`);
      const partial = await tick();
      dbOf(store).exec('DROP TRIGGER fail_pointer');
      const original = store.listReplies(anchor)[0]?.id;
      const interrupted = [partial.answered, partial.seen, partial.failed, pending(), debt()];
      const recovered = await tick();
      const recovery = [recovered.answered, recovered.seen, turns, pending(), debt(),
        ...[anchor, missing, sibling].map(id => store.listReplies(id).length),
        store.listReplies(missing)[0]?.refs?.includes(`msg:${original}`)];
      // A consumed post returns no usable row id. Exercise both the anchor and pointer branches.
      const a = request('Consumed anchor');
      const b = request('Consumed pointer');
      const post = store.post.bind(store);
      let consume = a;
      store.post = (input, options) => input.replyTo === consume ? { id: 0 } as ReturnType<MsgStore['post']> : post(input, options);
      const absent = await tick();
      const noAnchor = [absent.answered, absent.seen, absent.failed.sort(), pending().sort(), debt()];
      consume = b;
      const absentPointer = await tick();
      const noPointer = [absentPointer.answered, absentPointer.seen, absentPointer.failed, pending(), debt()];
      store.post = post;
      const retry = await tick();
      const restored = [retry.answered, turns, pending(), debt(), store.listReplies(a).length,
        store.listReplies(b)[0]?.refs?.includes(`msg:${store.listReplies(a)[0]?.id}`)];
      // probe check: drop the pointer rows → the same SQL must count the debt again
      const pointerIds = asks.slice(1).flatMap(id => store.listReplies(id).filter(r => r.from === TM).map(r => r.id));
      for (const id of pointerIds) dbOf(store).query('DELETE FROM msg_messages WHERE id = ?').run(id);
      const probe = debt();
      const seen = { answered: first.answered, threaded, pointers, afterDebt, tcOwnPending, secondRead: second.read, interrupted, recovery, noAnchor, noPointer, restored, probe };
      ctx.recorder.event('tm.reply-threading', seen);
      const expected = {
        answered: 4, threaded: { [asks[0]!]: 1, [asks[1]!]: 1, [asks[2]!]: 1, [solo]: 1 },
        pointers: [{ intent: 'info', refsBundled: true }, { intent: 'info', refsBundled: true }],
        afterDebt: {}, tcOwnPending: 0, secondRead: 0,
        interrupted: [2, 2, [missing], [missing], { [TM]: 1 }],
        recovery: [1, 1, 1, [], {}, 1, 1, 1, true],
        noAnchor: [0, 0, [a, b].sort(), [a, b].sort(), { [TM]: 2 }],
        noPointer: [1, 1, [b], [b], { [TM]: 1 }],
        restored: [1, 3, [], {}, 1, true], probe: { [TM]: 2 },
      };
      return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
        : simWorldFailure(JSON.stringify({ seen, expected }), 'train-manager reply threading');
    } finally { store.close(); }
  },
}];
