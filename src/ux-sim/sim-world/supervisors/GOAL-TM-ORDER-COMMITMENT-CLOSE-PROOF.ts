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
import { runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TM = 'TRAIN-MANAGER';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TM-ORDER-COMMITMENT-CLOSE-PROOF',
  title: 'OP 오더(기한 · done 조건 없음) 3통 → TM 답(--reply-to) 3 ⊕ 약속 행 3(기한 · 행동 · verify) · 제품이 done/blocked 닫음 · re-ask 0',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'state');
    const closedDir = join(ctx.universeRoot, 'state-closed');
    mkdirSync(join(dir, 'msg'), { recursive: true });
    mkdirSync(join(closedDir, 'msg'), { recursive: true });
    const store = new MsgStore(join(dir, 'msg', 'messages.db'));
    const closedStore = new MsgStore(join(closedDir, 'msg', 'messages.db'));
    try {
      const now = new Date();
      const deadline = new Date(now.getTime() + 60 * 60_000).toISOString();
      // E1: read-only answer ("미확인 · 확인한다") creates 3 commitments but must NOT close them.
      const orders = ['열차 대기 PR 3개 먼저 태워라', 'land-ratchet 거절 원인 보고', '수리 레인 막힘 해소'].map((body) =>
        store.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);
      if (orders.some((id) => busItemFor(store.getMessage(id)!) !== 'commitment'))
        return simWorldFailure(JSON.stringify(orders.map((id) => busItemFor(store.getMessage(id)!))), 'an order (request ⊕ deadline) is a commitment');
      const rep = await answerOwnInbox({ address: TM, store, l0: 'OP', now,
        voice: async (m) => ({ reply: `미확인 · 확인한다 (#${m.id})`, refs: [`mail:${m.id}`], folded: false }),
        bus: (item, space) => { const res = busPost(dir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
        busAck: (id, actor, space) => { const { busAck } = require('../../../op-context-bus/bus.js') as typeof import('../../../op-context-bus/bus.js'); busAck(dir, id, actor, { space }); return true; } });
      if (rep.answered !== 3) return simWorldFailure(JSON.stringify(rep), 'TM answers all three orders');
      for (const id of orders) {
        const replies = store.listReplies(id).filter((m) => m.from === TM);
        if (replies.length !== 1 || replies[0]!.replyTo !== id) return simWorldFailure(JSON.stringify(replies), `order #${id}: one reply on its thread (--reply-to)`);
      }
      const rows = readBus(dir, 'OP').filter((i) => i.type === 'commitment');
      const want = orders.map((id) => `msg:${id}`).sort();
      const got = rows.map((r) => r.refs[0]).sort();
      if (JSON.stringify(got) !== JSON.stringify(want) || rows.some((r) => r.owner !== TM || !(r.doneWhen ?? '').includes(deadline) || !(r.doneWhen ?? '').includes('행동') || !(r.doneWhen ?? '').includes('verify') || !(r.doneWhen ?? '').includes('blocked')))
        return simWorldFailure(JSON.stringify(rows.map((r) => ({ ref: r.refs[0], owner: r.owner, doneWhen: r.doneWhen }))), 'three open commitment rows owned by TM naming action, verification, blocked contract, and deadline');
      const expectedActions = new Map(orders.map((id) => [id, store.getMessage(id)!.body]));
      for (const r of rows) {
        const msgId = Number((r.refs[0] ?? '').replace(/^msg:/, ''));
        const action = expectedActions.get(msgId);
        if (!action || !(r.doneWhen ?? '').includes(action) || r.due !== deadline)
          return simWorldFailure(JSON.stringify({ id: r.id, due: r.due, doneWhen: r.doneWhen, action }), 'commitment row must include the ordered action and due deadline');
      }
      if (readAcks(dir).length !== 0)
        return simWorldFailure(JSON.stringify(readAcks(dir)), 'read-only answer must not close commitment rows');
      if (pendingOwnMail(store, TM, now.getTime()).length) return simWorldFailure('pending mail left', 'the next tick owes nothing — no re-ask path');

      // C1/U1: through the shipped runOwnInboxPass, 3 OP orders produce 3 actionable, verifiable commitments,
      // 3 threaded replies, and are closed by the product itself as done or blocked by their deadline (0 re-asks).
      const closedOrders = ['열차 대기 PR 3개 머지 실행', 'land-ratchet 거절 원인 점검', '수리 레인 막힘 해제'].map((body) =>
        closedStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);
      const outcomeByOrder = new Map<string | number, string>([
        [closedOrders[0]!, `done: PR 3개 병합 완료 · verify: train-status green (#${closedOrders[0]})`],
        [closedOrders[1]!, `done: 거절 사유 격리 확인 · verify: receipt=ok (#${closedOrders[1]})`],
        [closedOrders[2]!, `blocked: CI 잠금 해제 대기 · verify: lock-owner=OP (#${closedOrders[2]})`],
      ]);
      const passRep = await runOwnInboxPass({
        address: TM,
        store: closedStore,
        stateRoot: closedDir,
        l0: 'OP',
        space: 'OP',
        now,
        noFold: true,
        voice: async (m) => ({ reply: outcomeByOrder.get(m.id) ?? `done: 완료 (#${m.id})`, refs: [`mail:${m.id}`], folded: false }),
        bus: (item, space) => { const res = busPost(closedDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
      });
      if (passRep.answered !== 3) return simWorldFailure(JSON.stringify(passRep), 'product pass answers all 3 orders');
      for (const id of closedOrders) {
        const replies = closedStore.listReplies(id).filter((m) => m.from === TM);
        if (replies.length !== 1 || replies[0]!.replyTo !== id) return simWorldFailure(JSON.stringify(replies), `closed order #${id}: one reply on its thread (--reply-to)`);
      }
      const closedRows = readBus(closedDir, 'OP').filter((i) => i.type === 'commitment');
      const wantClosed = closedOrders.map((id) => `msg:${id}`).sort();
      const gotClosed = closedRows.map((r) => r.refs[0]).sort();
      if (JSON.stringify(gotClosed) !== JSON.stringify(wantClosed) || closedRows.some((r) => r.owner !== TM || !(r.doneWhen ?? '').includes(deadline) || !(r.doneWhen ?? '').includes('행동') || !(r.doneWhen ?? '').includes('verify')))
        return simWorldFailure(JSON.stringify(closedRows), 'expected 3 commitments with action, deadline, and verification');
      const ackedIds = new Set(readAcks(closedDir).map((a) => a.id));
      if (closedRows.some((r) => !ackedIds.has(r.id)))
        return simWorldFailure(JSON.stringify({ expected: closedRows.map((r) => r.id), observedAcks: [...ackedIds] }), 'product must close all 3 commitment rows as done or blocked by deadline');
      if (pendingOwnMail(closedStore, TM, now.getTime()).length !== 0)
        return simWorldFailure('pending mail left after closure', 'zero re-asks expected after closure');

      // repair off: the old rule (done condition only) leaves these orders without a row
      const oldRule = (m: { intent?: string | null; kind?: string | null; doneWhen?: string | null }) =>
        (m.intent === 'request' || m.kind === 'request') && !!m.doneWhen?.trim();
      if (orders.some((id) => oldRule(store.getMessage(id)!)))
        return simWorldFailure('old rule matched', 'control: the pre-fix rule writes no commitment for these orders');
      ctx.recorder.event('tm-order-commitment', { orders: orders.length, commitments: rows.length, closedByProduct: closedRows.length, deadline });
      return { ok: true };
    } finally {
      store.close();
      closedStore.close();
    }
  },
}];
