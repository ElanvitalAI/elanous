// PROMISE-KEPT-TM-ORDER-COMMITMENT-CLOSE — OP orders create actionable verifiable commitments with deadline and close on time
// Drives the shipped entry (`runOwnInboxPass`) against `MsgStore` and `op-context-bus` in `ctx.universeRoot`.
// Checks:
// 1. Read-only / ack-like voice replies ("미확인 · 확인한다", "gh/eln 읽기만 함", "확인 중") on 3 deadline-only OP orders
//    create 3 threaded replies (--reply-to) and 3 open commitments containing the actual ordered action, deadline (due + doneWhen),
//    and verify contract — and NEVER close/ack those commitments.
// 2. Actionable voice replies (done · verify / blocked · verify) on 3 deadline-only OP orders through `runOwnInboxPass`
//    create 3 threaded replies and 3 commitments with actual ordered action, due, and verify, and close all 3 within deadline,
//    with 0 pending re-asks and 0 duplicate work on a second pass.
// 3. Past-deadline closure is refused (remains open).
// 4. Bundled non-prescription orders preserve TM-VOICE-REPLY-THREADED per-order threaded replies + commitments.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TM = 'TRAIN-MANAGER';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-TM-ORDER-COMMITMENT-CLOSE',
    title: 'OP orders create actionable verifiable commitments with deadline and close on time',
    async run(ctx) {
      const readonlyDir = join(ctx.universeRoot, 'state-readonly');
      const closedDir = join(ctx.universeRoot, 'state-closed');
      const lateDir = join(ctx.universeRoot, 'state-late');
      const bundleDir = join(ctx.universeRoot, 'state-bundle');
      for (const d of [readonlyDir, closedDir, lateDir, bundleDir]) {
        mkdirSync(join(d, 'msg'), { recursive: true });
      }

      const readonlyStore = new MsgStore(join(readonlyDir, 'msg', 'messages.db'));
      const closedStore = new MsgStore(join(closedDir, 'msg', 'messages.db'));
      const lateStore = new MsgStore(join(lateDir, 'msg', 'messages.db'));
      const bundleStore = new MsgStore(join(bundleDir, 'msg', 'messages.db'));

      try {
        const now = new Date('2026-12-25T10:00:00.000Z');
        const deadline = new Date(now.getTime() + 60 * 60_000).toISOString();

        // 1. Read-only / ack-only replies must NOT close commitments, and each commitment must name the actual ordered action + due.
        const readonlyBodies = [
          '열차 대기 PR 3개 먼저 태워라',
          'land-ratchet 거절 원인 보고',
          '수리 레인 막힘 해소',
        ];
        const readonlyOrders = readonlyBodies.map((body) =>
          readonlyStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);
        const readonlyReplies = new Map<string | number, string>([
          [readonlyOrders[0]!, `미확인 · 확인한다 (#${readonlyOrders[0]})`],
          [readonlyOrders[1]!, `gh/eln 읽기만 함 (#${readonlyOrders[1]})`],
          [readonlyOrders[2]!, `확인 중 (#${readonlyOrders[2]})`],
        ]);
        const readonlyPass = await runOwnInboxPass({
          address: TM,
          store: readonlyStore,
          stateRoot: readonlyDir,
          l0: 'OP',
          space: 'OP',
          now,
          noFold: true,
          voice: async (m) => ({ reply: readonlyReplies.get(m.id) ?? `미확인 (#${m.id})`, refs: [`mail:${m.id}`], folded: false }),
          bus: (item, space) => { const res = busPost(readonlyDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
        });
        if (readonlyPass.answered !== 3) {
          return simWorldFailure(JSON.stringify(readonlyPass), 'read-only pass must answer all 3 OP orders');
        }
        const readonlyRows = readBus(readonlyDir, 'OP').filter((i) => i.type === 'commitment');
        if (readonlyRows.length !== 3) {
          return simWorldFailure(JSON.stringify(readonlyRows), '3 OP orders must produce 3 commitment rows');
        }
        for (let idx = 0; idx < readonlyOrders.length; idx++) {
          const orderId = readonlyOrders[idx]!;
          const action = readonlyBodies[idx]!;
          const row = readonlyRows.find((r) => r.refs[0] === `msg:${orderId}`);
          if (!row || row.owner !== TM || row.due !== deadline || !(row.doneWhen ?? '').includes(action) || !(row.doneWhen ?? '').includes(deadline) || !(row.doneWhen ?? '').includes('verify') || !(row.doneWhen ?? '').includes('blocked')) {
            return simWorldFailure(JSON.stringify({ orderId, action, row }), 'commitment row must name actual ordered action, due deadline, verify, and blocked contract');
          }
          const replies = readonlyStore.listReplies(orderId).filter((m) => m.from === TM);
          if (replies.length !== 1 || replies[0]!.replyTo !== orderId) {
            return simWorldFailure(JSON.stringify(replies), `order #${orderId} must have one threaded reply (--reply-to)`);
          }
        }
        if (readAcks(readonlyDir).length !== 0) {
          return simWorldFailure(JSON.stringify(readAcks(readonlyDir)), 'read-only voice replies must not close commitment rows');
        }

        // 2. Actionable done/blocked replies within deadline close all 3 commitments with 0 re-asks.
        const closedBodies = [
          '열차 대기 PR 3개 머지 실행',
          'land-ratchet 거절 원인 점검',
          '수리 레인 막힘 해제',
        ];
        const closedOrders = closedBodies.map((body) =>
          closedStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);
        const closedReplies = new Map<string | number, string>([
          [closedOrders[0]!, `done: PR 3개 병합 완료 · verify: train-status green (#${closedOrders[0]})`],
          [closedOrders[1]!, `done: 거절 사유 격리 확인 · verify: receipt=ok (#${closedOrders[1]})`],
          [closedOrders[2]!, `blocked: CI 잠금 해제 대기 · verify: lock-owner=OP (#${closedOrders[2]})`],
        ]);
        const closedPass = await runOwnInboxPass({
          address: TM,
          store: closedStore,
          stateRoot: closedDir,
          l0: 'OP',
          space: 'OP',
          now,
          noFold: true,
          voice: async (m) => ({ reply: closedReplies.get(m.id) ?? `done: 완료 (#${m.id})`, refs: [`mail:${m.id}`], folded: false }),
          bus: (item, space) => { const res = busPost(closedDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
        });
        if (closedPass.answered !== 3) {
          return simWorldFailure(JSON.stringify(closedPass), 'closed pass must answer all 3 OP orders');
        }
        const closedRows = readBus(closedDir, 'OP').filter((i) => i.type === 'commitment');
        if (closedRows.length !== 3) {
          return simWorldFailure(JSON.stringify(closedRows), '3 OP orders must produce 3 commitment rows');
        }
        const closedAcks = new Set(readAcks(closedDir).map((a) => a.id));
        for (let idx = 0; idx < closedOrders.length; idx++) {
          const orderId = closedOrders[idx]!;
          const action = closedBodies[idx]!;
          const row = closedRows.find((r) => r.refs[0] === `msg:${orderId}`);
          if (!row || row.owner !== TM || row.due !== deadline || !(row.doneWhen ?? '').includes(action) || !(row.doneWhen ?? '').includes(deadline) || !(row.doneWhen ?? '').includes('verify')) {
            return simWorldFailure(JSON.stringify({ orderId, action, row }), 'closed commitment row must name actual ordered action, due deadline, and verify');
          }
          if (!closedAcks.has(row.id)) {
            return simWorldFailure(JSON.stringify({ id: row.id, acks: [...closedAcks] }), 'commitment must close as done or blocked within deadline');
          }
          const replies = closedStore.listReplies(orderId).filter((m) => m.from === TM);
          if (replies.length !== 1 || replies[0]!.replyTo !== orderId) {
            return simWorldFailure(JSON.stringify(replies), `closed order #${orderId} must have one threaded reply (--reply-to)`);
          }
        }
        if (pendingOwnMail(closedStore, TM, now.getTime()).length !== 0) {
          return simWorldFailure('pending mail left after closure', 'zero re-asks expected after closure');
        }
        // Repeated pass must be a no-op (0 answered, 0 duplicate commitments).
        const repeatPass = await runOwnInboxPass({
          address: TM,
          store: closedStore,
          stateRoot: closedDir,
          l0: 'OP',
          space: 'OP',
          now,
          noFold: true,
          voice: async () => { throw new Error('voice must not be called on repeated pass'); },
          bus: (item, space) => { const res = busPost(closedDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
        });
        if (repeatPass.answered !== 0 || readBus(closedDir, 'OP').filter((i) => i.type === 'commitment').length !== 3) {
          return simWorldFailure(JSON.stringify(repeatPass), 'repeated pass must not re-answer or duplicate commitments');
        }

        // 3. Past-deadline reply must NOT close the commitment as timely.
        const pastDeadline = new Date(now.getTime() - 60_000).toISOString();
        const lateOrderId = lateStore.post({
          from: 'OP',
          to: TM,
          kind: 'request',
          intent: 'request',
          needsAck: true,
          deadlineAt: pastDeadline,
          body: '만료된 오더 확인',
        }).id;
        await runOwnInboxPass({
          address: TM,
          store: lateStore,
          stateRoot: lateDir,
          l0: 'OP',
          space: 'OP',
          now,
          noFold: true,
          voice: async () => ({ reply: `done: 늦은 완료 · verify: ok (#${lateOrderId})`, refs: [`mail:${lateOrderId}`], folded: false }),
          bus: (item, space) => { const res = busPost(lateDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
        });
        if (readAcks(lateDir).length !== 0) {
          return simWorldFailure(JSON.stringify(readAcks(lateDir)), 'past-deadline reply must not auto-close commitment');
        }

        // 4. TM-VOICE-REPLY-THREADED: bundled non-prescription orders still get per-order threaded replies and commitments.
        const bundleBodies = ['묶음 오더 A 실행', '묶음 오더 B 점검'];
        const bundleOrders = bundleBodies.map((body) =>
          bundleStore.post({ from: 'COS', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);
        const bundlePass = await runOwnInboxPass({
          address: TM,
          store: bundleStore,
          stateRoot: bundleDir,
          l0: 'OP',
          space: 'OP',
          now,
          noFold: true,
          voice: async (m) => ({ reply: `done: 묶음 처리 완료 · verify: bundle=ok (#${m.id})`, refs: [`mail:${m.id}`], folded: false }),
          bus: (item, space) => { const res = busPost(bundleDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
        });
        if (bundlePass.answered !== 2) {
          return simWorldFailure(JSON.stringify(bundlePass), 'bundled orders must both be answered');
        }
        for (const id of bundleOrders) {
          const replies = bundleStore.listReplies(id).filter((m) => m.from === TM);
          if (replies.length !== 1 || replies[0]!.replyTo !== id) {
            return simWorldFailure(JSON.stringify(replies), `bundled order #${id} must keep threaded reply`);
          }
        }
        const bundleRows = readBus(bundleDir, 'OP').filter((i) => i.type === 'commitment');
        if (bundleRows.length !== 2) {
          return simWorldFailure(JSON.stringify(bundleRows), 'bundled orders must produce 2 commitments');
        }

        ctx.recorder.event('promise-kept-tm-order-commitment-close', {
          readonlyOrders: readonlyOrders.length,
          closedOrders: closedOrders.length,
          closedAcks: closedAcks.size,
          bundleOrders: bundleOrders.length,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 3,
          costUsd: 0,
          timeMs: 1,
        });
        return { ok: true };
      } finally {
        readonlyStore.close();
        closedStore.close();
        lateStore.close();
        bundleStore.close();
      }
    },
  },
];
