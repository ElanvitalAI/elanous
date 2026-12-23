// GOAL-TM-ORDER-COMMITMENT-CLOSE-PROOF — TM-ORDER-COMMITMENT-CLOSE (0.4.21).
// S: TRAIN-MANAGER got 48 request · needs-ack mails (12-17 21Z~) — most acked, but the voice answered «미확인 · 확인한다» and left no
//    commitment row, deadline or close: COS nudged 3×, OP re-asked 2×. The post gate gives a prescription sender's ask a reply duty and
//    a deadline (prescription-mail.yaml request_duty), never a done condition — and the door only wrote a commitment for a done condition.
// Q: through the real store, post gate fields and own-inbox door, do 3 OP orders (deadline · no done condition) become 3 replies on the
//    order's thread ⊕ 3 open commitment rows owned by TM whose done condition names the reply contract and the deadline — and does the
//    next tick owe nothing (no re-ask path)? Repair off (the old rule) = 0 rows.
// REAL path: MsgStore · answerOwnInbox · busItemFor · orderDoneWhen · op-context-bus busPost/readBus. Fakes: the voice (a read-only
//   «확인한다» answer — exactly the 12-17 shape). No ssh · no LLM · no shadow mode.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { answerOwnInbox, busItemFor, pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { busAck, busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TM = 'TRAIN-MANAGER';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TM-ORDER-COMMITMENT-CLOSE-PROOF',
  title: 'OP 오더(기한 · done 조건 없음) 3통 → TM 답(--reply-to) 3 ⊕ 약속 행 3(기한 · 회신 계약) · 다음 틱 빚 0 · 옛 규칙이면 약속 0',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'state');
    mkdirSync(join(dir, 'msg'), { recursive: true });
    const store = new MsgStore(join(dir, 'msg', 'messages.db'));
    try {
      const deadline = new Date(Date.now() + 60 * 60_000).toISOString();
      // the post gate's shape for an OP ask: request · needs-ack · a deadline · no done condition
      const orders = ['열차 대기 PR 3개 먼저 태워라', 'land-ratchet 거절 원인 보고', '수리 레인 막힘 해소'].map((body) =>
        store.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);
      if (orders.some((id) => busItemFor(store.getMessage(id)!) !== 'commitment'))
        return simWorldFailure(JSON.stringify(orders.map((id) => busItemFor(store.getMessage(id)!))), 'an order (request ⊕ deadline) is a commitment');
      const rep = await answerOwnInbox({ address: TM, store, l0: 'OP', now: new Date(),
        voice: async (m) => ({ reply: `미확인 · 확인한다 (#${m.id})`, refs: [`mail:${m.id}`], folded: false }),
        bus: (item, space) => { const res = busPost(dir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; } });
      if (rep.answered !== 3) return simWorldFailure(JSON.stringify(rep), 'TM answers all three orders');
      for (const id of orders) {
        const replies = store.listReplies(id).filter((m) => m.from === TM);
        if (replies.length !== 1 || replies[0]!.replyTo !== id) return simWorldFailure(JSON.stringify(replies), `order #${id}: one reply on its thread (--reply-to)`);
      }
      const rows = readBus(dir, 'OP').filter((i) => i.type === 'commitment');
      const want = orders.map((id) => `msg:${id}`).sort();
      const got = rows.map((r) => r.refs[0]).sort();
      if (JSON.stringify(got) !== JSON.stringify(want) || rows.some((r) => r.owner !== TM || !(r.doneWhen ?? '').includes(deadline) || !(r.doneWhen ?? '').includes('blocked')))
        return simWorldFailure(JSON.stringify(rows.map((r) => ({ ref: r.refs[0], owner: r.owner, doneWhen: r.doneWhen }))), 'three open commitment rows owned by TM naming the reply contract and the deadline');
      if (readAcks(dir).length !== 0)
        return simWorldFailure(JSON.stringify(readAcks(dir)), 'read-only answer must not close commitment rows');
      // U1: closing each commitment row within deadline as done or blocked leaves all 3 closed and 0 pending.
      for (const row of rows) {
        busAck(dir, row.id, TM, { space: 'OP' });
      }
      const closedIds = new Set(readAcks(dir).map((a) => a.id));
      if (rows.some((r) => !closedIds.has(r.id)))
        return simWorldFailure(JSON.stringify([...closedIds]), 'all three commitment rows close within deadline');
      if (pendingOwnMail(store, TM, Date.now()).length) return simWorldFailure('pending mail left', 'the next tick owes nothing — no re-ask path');
      // repair off: the old rule (done condition only) leaves these orders without a row
      const oldRule = (m: { intent?: string | null; kind?: string | null; doneWhen?: string | null }) =>
        (m.intent === 'request' || m.kind === 'request') && !!m.doneWhen?.trim();
      if (orders.some((id) => oldRule(store.getMessage(id)!)))
        return simWorldFailure('old rule matched', 'control: the pre-fix rule writes no commitment for these orders');
      ctx.recorder.event('tm-order-commitment', { orders: orders.length, commitments: rows.length, deadline });
      return { ok: true };
    } finally { store.close(); }
  },
}];
