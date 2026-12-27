// PROMISE-KEPT-SCENES-LOOK-AT-THE-CORE-07 — TM-ORDER-COMMITMENT-CLOSE & ELAN-BODYLESS-ORGAN-RUNTIME proof.
// Drives runOwnInboxPass on real MsgStore + op-context-bus to verify:
// 1. Bare "done", unverified "done", and read-only replies create open commitment rows but do NOT close them (busAck = 0).
// 2. Three OP orders with verified done / reasoned blocked replies within deadline create 3 threaded replies, 3 commitment rows
//    (action, deadline, verification criteria), close all 3 by deadline, and leave zero re-asks.
// 3. Past-deadline replies and bare "blocked" do NOT close commitments.
// 4. All existing GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF checks remain green.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as elanBodylessScenarios } from './GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF.js';

const TM = 'TRAIN-MANAGER';
const T0 = Date.parse('2026-12-20T00:00:00.000Z');
const MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SCENES-LOOK-AT-THE-CORE-07',
  title: 'runOwnInboxPass enforces TM order commitments (action, deadline, verify, --reply-to), rejects bare done/read-only acks, closes 3 OP orders by deadline with 0 re-asks',
  async run(ctx) {
    // E1: Everything GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF checks today still holds.
    const elanScene = elanBodylessScenarios.find((s) => s.id === 'GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF');
    if (!elanScene) return simWorldFailure('GOAL-ELAN-BODYLESS-ORGAN-RUNTIME-PROOF not found', 'missing-elan-proof');
    const elanRes = await elanScene.run(ctx);
    if (!elanRes.ok) return elanRes;

    const now = new Date(T0);
    const deadline = new Date(T0 + 60 * MIN).toISOString();

    // U1: Bare "done", unverified "done", and read-only replies must NOT close commitments.
    const openDir = join(ctx.universeRoot, 'core07-tm-open');
    mkdirSync(join(openDir, 'msg'), { recursive: true });
    const openStore = new MsgStore(join(openDir, 'msg', 'messages.db'));
    try {
      const openOrders = [
        '열차 대기 PR 3개 먼저 태워라',
        'land-ratchet 거절 원인 보고',
        '수리 레인 막힘 해소',
      ].map((body) => openStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);

      const openReplies = new Map<string | number, string>([
        [openOrders[0]!, 'done'],
        [openOrders[1]!, 'done: PR 3개 병합'],
        [openOrders[2]!, `미확인 · 확인한다 (#${openOrders[2]})`],
      ]);
      const openRep = await runOwnInboxPass({
        address: TM,
        store: openStore,
        stateRoot: openDir,
        l0: 'OP',
        space: 'OP',
        now,
        noFold: true,
        voice: async (m) => ({ reply: openReplies.get(m.id) ?? 'done', refs: [`mail:${m.id}`], folded: false }),
        bus: (item, space) => { const res = busPost(openDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
      });
      if (openRep.answered !== 3) return simWorldFailure(JSON.stringify(openRep), 'expected 3 answered orders in open pass');
      for (const id of openOrders) {
        const replies = openStore.listReplies(id).filter((m) => m.from === TM);
        if (replies.length !== 1 || replies[0]!.replyTo !== id) {
          return simWorldFailure(JSON.stringify(replies), `order #${id}: expected 1 threaded reply (--reply-to)`);
        }
      }
      const openRows = readBus(openDir, 'OP').filter((r) => r.type === 'commitment');
      if (openRows.length !== 3 || openRows.some((r) => r.owner !== TM || !(r.doneWhen ?? '').includes(deadline) || !(r.doneWhen ?? '').includes('행동') || !(r.doneWhen ?? '').includes('verify'))) {
        return simWorldFailure(JSON.stringify(openRows), 'expected 3 commitment rows with action, deadline, and verify criteria');
      }
      if (readAcks(openDir).length !== 0) {
        return simWorldFailure(JSON.stringify(readAcks(openDir)), 'bare done, unverified done, and read-only replies must not close commitment rows');
      }
      if (pendingOwnMail(openStore, TM, now.getTime()).length !== 0) {
        return simWorldFailure('pending mail left', 'zero re-asks expected after open pass');
      }
      ctx.recorder.event('tm.open', { orders: openOrders.length, commitments: openRows.length, acks: readAcks(openDir).length });
    } finally {
      openStore.close();
    }

    // C1: 3 OP orders -> 3 commitments (action, deadline, verify) + threaded replies -> closed as verified done/blocked by deadline -> 0 re-asks.
    const closedDir = join(ctx.universeRoot, 'core07-tm-closed');
    mkdirSync(join(closedDir, 'msg'), { recursive: true });
    const closedStore = new MsgStore(join(closedDir, 'msg', 'messages.db'));
    try {
      const closedOrders = [
        '열차 대기 PR 3개 머지 실행',
        'land-ratchet 거절 원인 점검',
        '수리 레인 막힘 해제',
      ].map((body) => closedStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body }).id);

      const closedReplies = new Map<string | number, string>([
        [closedOrders[0]!, `done: PR 3개 병합 완료 · verify: train-status green (#${closedOrders[0]})`],
        [closedOrders[1]!, `done: 거절 사유 격리 확인 · verify: receipt=ok (#${closedOrders[1]})`],
        [closedOrders[2]!, `blocked: CI 잠금 해제 대기 · verify: lock-owner=OP (#${closedOrders[2]})`],
      ]);
      const closedRep = await runOwnInboxPass({
        address: TM,
        store: closedStore,
        stateRoot: closedDir,
        l0: 'OP',
        space: 'OP',
        now,
        noFold: true,
        voice: async (m) => ({ reply: closedReplies.get(m.id) ?? 'done', refs: [`mail:${m.id}`], folded: false }),
        bus: (item, space) => { const res = busPost(closedDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
      });
      if (closedRep.answered !== 3) return simWorldFailure(JSON.stringify(closedRep), 'expected 3 answered orders in closed pass');
      for (const id of closedOrders) {
        const replies = closedStore.listReplies(id).filter((m) => m.from === TM);
        if (replies.length !== 1 || replies[0]!.replyTo !== id) {
          return simWorldFailure(JSON.stringify(replies), `closed order #${id}: expected 1 threaded reply (--reply-to)`);
        }
      }
      const closedRows = readBus(closedDir, 'OP').filter((r) => r.type === 'commitment');
      const wantRefs = closedOrders.map((id) => `msg:${id}`).sort();
      const gotRefs = closedRows.map((r) => r.refs[0]).sort();
      if (JSON.stringify(gotRefs) !== JSON.stringify(wantRefs) || closedRows.some((r) => r.owner !== TM || !(r.doneWhen ?? '').includes(deadline) || !(r.doneWhen ?? '').includes('행동') || !(r.doneWhen ?? '').includes('verify'))) {
        return simWorldFailure(JSON.stringify(closedRows), 'expected 3 commitment rows owned by TM with action, deadline, and verify criteria');
      }
      const ackedIds = new Set(readAcks(closedDir).map((a) => a.id));
      if (closedRows.some((r) => !ackedIds.has(r.id))) {
        return simWorldFailure(JSON.stringify({ expected: closedRows.map((r) => r.id), acked: [...ackedIds] }), 'all 3 commitments must close as verified done or blocked by deadline');
      }
      if (pendingOwnMail(closedStore, TM, now.getTime()).length !== 0) {
        return simWorldFailure('pending mail left after closure', 'zero re-asks expected after closure');
      }
      ctx.recorder.event('tm.closed', { orders: closedOrders.length, commitments: closedRows.length, acks: ackedIds.size });
    } finally {
      closedStore.close();
    }

    // Edge: past-deadline verified reply and bare "blocked" must not close commitment rows.
    const edgeDir = join(ctx.universeRoot, 'core07-tm-edge');
    mkdirSync(join(edgeDir, 'msg'), { recursive: true });
    const edgeStore = new MsgStore(join(edgeDir, 'msg', 'messages.db'));
    try {
      const expiredDeadline = new Date(T0 + 10 * MIN).toISOString();
      const lateOrder = edgeStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: expiredDeadline, body: '기한 지난 오더' }).id;
      const bareBlockedOrder = edgeStore.post({ from: 'OP', to: TM, kind: 'request', intent: 'request', needsAck: true, deadlineAt: deadline, body: '사유 없는 blocked 오더' }).id;
      const edgeRep = await runOwnInboxPass({
        address: TM,
        store: edgeStore,
        stateRoot: edgeDir,
        l0: 'OP',
        space: 'OP',
        now: new Date(T0 + 20 * MIN),
        noFold: true,
        voice: async (m) => ({
          reply: m.id === lateOrder ? `done: 늦은 완료 · verify: ok (#${m.id})` : 'blocked',
          refs: [`mail:${m.id}`],
          folded: false,
        }),
        bus: (item, space) => { const res = busPost(edgeDir, item, { space }); return res.kind === 'posted' ? res.entry.id : res.id; },
      });
      if (edgeRep.answered !== 2) return simWorldFailure(JSON.stringify(edgeRep), 'expected 2 answered orders in edge pass');
      if (readAcks(edgeDir).length !== 0) {
        return simWorldFailure(JSON.stringify(readAcks(edgeDir)), 'past-deadline reply and bare blocked must not close commitment rows');
      }
      if (bareBlockedOrder <= 0) return simWorldFailure('invalid order id', 'edge setup');
      ctx.recorder.event('tm.edge', { acks: readAcks(edgeDir).length });
    } finally {
      edgeStore.close();
    }

    return { ok: true };
  },
}];
