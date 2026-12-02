// SEAT-INBOX-PLAN-ACK-B2: automatic ack/accept/reject/done receipts driven by update_plan and
// decomposed mail tasks, plus sender-side receipt summaries.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  _clearPlanListenersForTesting,
  _resetPlanStateForTesting,
  dispatchUpdatePlan,
} from '../../code-edit/plan-tool.js';
import type { Receipt } from '../../msg/msg-receipts.js';
import { MsgStore } from '../../msg/msg-store.js';
import {
  listSenderReceipts,
  parseMailMessageId,
  syncDecomposedPlanReceipts,
  wirePlanToolReceipts,
} from './seat-inbox-plan-ack.js';
import type { DecomposedTask } from './seat-task-decompose.js';

const FIXED = new Date('2026-12-02T05:45:00.000Z');

afterEach(() => {
  _clearPlanListenersForTesting();
  _resetPlanStateForTesting();
});

describe('SEAT-INBOX-PLAN-ACK-B2: plan tool automatic ack/accept/done + sender receipts', () => {
  test('update_plan automatically records accepted (compat ack) while in progress and done with artifact evidence when all linked steps complete', async () => {
    const store = new MsgStore(':memory:', { now: () => FIXED });
    const observedBySender: Receipt[] = [];
    const bridge = wirePlanToolReceipts({
      store,
      recipient: 'HAND-AGY-4',
      onSenderReceipt: (receipt) => observedBySender.push(receipt),
    });

    try {
      const req = store.post({ from: 'OP', to: 'HAND-AGY-4', kind: 'request', body: 'Implement B2 plan ack' });
      const stepA = `Wire update_plan subscription (msg:${req.id})`;
      const stepB = `Add sender receipt summary (msg:${req.id})`;

      // Step 1: plan enters pending/in_progress → automatic `accepted` receipt (compat ack hides unread).
      const first = await dispatchUpdatePlan({
        plan: [
          { step: stepA, status: 'in_progress' },
          { step: stepB, status: 'pending' },
        ],
      });
      expect(first.state).toBeDefined();
      expect(observedBySender.map((r) => r.state)).toEqual(['accepted']);
      expect(store.unreadCount('HAND-AGY-4')).toBe(0);

      // Step 2: only 1 of 2 linked steps completed → stays `accepted` (not prematurely `done`!).
      await dispatchUpdatePlan({
        plan: [
          { step: stepA, status: 'completed', artifacts: ['/repo/src/a.ts'] },
          { step: stepB, status: 'in_progress' },
        ],
      });
      expect(observedBySender.map((r) => r.state)).toEqual(['accepted']);

      // Step 3: all linked steps completed → automatic `done` receipt with artifact evidence!
      await dispatchUpdatePlan({
        plan: [
          { step: stepA, status: 'completed', artifacts: ['/repo/src/a.ts'] },
          { step: stepB, status: 'completed', artifacts: ['/repo/src/b.ts'] },
        ],
      });
      expect(observedBySender.map((r) => r.state)).toEqual(['accepted', 'done']);

      // Sender-side receipt query ("보낸 쪽 영수증") reflects full progression + evidence.
      const senderView = listSenderReceipts(store, 'OP', { messageId: req.id });
      expect(senderView).toHaveLength(1);
      expect(senderView[0]).toMatchObject({
        messageId: req.id,
        from: 'OP',
        recipient: 'HAND-AGY-4',
        latestState: 'done',
        evidence: 'artifacts:/repo/src/a.ts,/repo/src/b.ts',
      });
      expect(senderView[0]!.history.map((r) => r.state)).toEqual(['accepted', 'done']);
    } finally {
      bridge.dispose();
      store.close();
    }
  });

  test('supports explicit linkStep() without requiring msg:<id> text in step prose', async () => {
    const store = new MsgStore(':memory:', { now: () => FIXED });
    const bridge = wirePlanToolReceipts({ store, recipient: 'TC' });
    try {
      const req = store.post({ from: 'OP', to: 'TC', kind: 'request', body: 'Review PR #41800' });
      bridge.linkStep('Review PR #41800', req.id);
      await dispatchUpdatePlan({
        plan: [{ step: 'Review PR #41800', status: 'completed' }],
        explanation: 'PR #41800 reviewed and green',
      });
      const senderView = listSenderReceipts(store, 'OP', { messageId: req.id });
      expect(senderView[0]?.latestState).toBe('done');
      expect(senderView[0]?.evidence).toBe('PR #41800 reviewed and green');
    } finally {
      bridge.dispose();
      store.close();
    }
  });

  test('syncDecomposedPlanReceipts records accepted, done, and rejected (cancelled/superseded) receipts', () => {
    const store = new MsgStore(':memory:', { now: () => FIXED });
    try {
      const mActive = store.post({ from: 'OP', to: 'MK', kind: 'request', body: 'Active task' });
      const mDone = store.post({ from: 'OP', to: 'MK', kind: 'request', body: 'Done task' });
      const mCancel = store.post({ from: 'OP', to: 'MK', kind: 'request', body: 'Cancelled task' });

      const tasks: DecomposedTask[] = [
        {
          id: 't-1', seq: 1, title: 'Active task', priority: 'p0', deps: [],
          sourceRequestId: `msg:${mActive.id}`, sourceText: 'Active task', status: 'active',
        },
        {
          id: 't-2', seq: 2, title: 'Done task', priority: 'normal', deps: [],
          sourceRequestId: `msg:${mDone.id}`, sourceText: 'Done task', status: 'done',
          doneEvidence: 'PREGATE-GREEN/999',
        },
        {
          id: 't-3', seq: 3, title: 'Cancelled task', priority: 'normal', deps: [],
          sourceRequestId: `msg:${mCancel.id}`, sourceText: 'Cancelled task', status: 'superseded',
          supersededBy: 't-1',
        },
      ];

      const transitions = syncDecomposedPlanReceipts(store, 'MK', tasks);
      expect(transitions.map((t) => [t.messageId, t.state, t.recorded])).toEqual([
        [mActive.id, 'accepted', true],
        [mDone.id, 'done', true],
        [mCancel.id, 'rejected', true],
      ]);

      const senderView = listSenderReceipts(store, 'OP');
      const byId = new Map(senderView.map((s) => [s.messageId, s]));
      expect(byId.get(mActive.id)?.latestState).toBe('accepted');
      expect(byId.get(mDone.id)?.latestState).toBe('done');
      expect(byId.get(mDone.id)?.evidence).toBe('PREGATE-GREEN/999');
      expect(byId.get(mCancel.id)?.latestState).toBe('rejected');
      expect(byId.get(mCancel.id)?.reason).toBe('superseded-by:t-1');
    } finally {
      store.close();
    }
  });

  test('parseMailMessageId extracts structured ids cleanly and ignores non-mail text', () => {
    expect(parseMailMessageId('msg:12345')).toBe(12345);
    expect(parseMailMessageId('Ship fix (msg:99)')).toBe(99);
    expect(parseMailMessageId('42')).toBe(42);
    expect(parseMailMessageId('plain step without mail id')).toBeNull();
    expect(parseMailMessageId('msg:0')).toBeNull();
  });
});
