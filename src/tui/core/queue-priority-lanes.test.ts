import { describe, expect, test } from 'bun:test';
import { createNextTuiQueue } from './queue.js';
import { queuedNoticesMatching } from './queued-notice-match.js';
import { createQueueFinishFirst, decideIdleQueue, midTurnMailAction, NO_WAITS, type QueueClassItem } from '../queue-finish-first.js';
import { readStewardMailPolicy } from '../../kit/mail-route/steward-mail.js';

/**
 * SEAT-QUEUE-PRIORITY-LANES (대표 11-30 05:3x) — expectations are literals (rule 11), the clock is the queue's own seam.
 * Live evidence: seat-state/OP/evidence/20261130/OP-QUEUE-ROOT.md.
 */
const TEN_MIN = 600_000;

function opQueue() {
  let t = 1_000_000;
  const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, now: () => t });
  return { queue, advance: (ms: number) => { t += ms; } };
}

describe('SEAT-QUEUE-PRIORITY-LANES — steward digest rows ripen on their window only', () => {
  test('a one-second pause between two turns (seat idle) does not ripen a digest row; its window does', () => {
    const { queue, advance } = opQueue();
    for (let i = 1; i <= 20; i += 1) queue.enqueueNotice(`info ${i}`, 'seat-mail', { msgId: 100 + i, passive: true, digestWindowMs: TEN_MIN });
    queue.setSeatIdle(true);
    expect(queue.autoDispatchCount).toBe(0);
    expect(queue.drainNotices()).toEqual({ kind: 'none' });
    advance(TEN_MIN - 1);
    expect(queue.autoDispatchCount).toBe(0);
    advance(1);
    expect(queue.autoDispatchCount).toBe(20);
    const drained = queue.drainNotices();
    expect(drained.kind).toBe('notices');
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120]);
    expect(queue.count).toBe(0);
  });

  test('a request joins the next bundle alone, ahead of digest rows that are still inside their window', () => {
    const { queue } = opQueue();
    for (let i = 1; i <= 5; i += 1) queue.enqueueNotice(`info ${i}`, 'seat-mail', { msgId: 200 + i, passive: true, digestWindowMs: TEN_MIN });
    queue.enqueueNotice('please decide the cut', 'seat-mail', { msgId: 300, mailClass: 'P1', mailIntent: 'request' });
    queue.setSeatIdle(true);
    expect(queue.autoDispatchCount).toBe(1);
    const drained = queue.drainNotices();
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([300]);
    expect(queue.count).toBe(5);
  });

  test('once the window passed, the bundle carries the request first and the digest rows after it', () => {
    const { queue, advance } = opQueue();
    queue.enqueueNotice('info a', 'seat-mail', { msgId: 401, passive: true, digestWindowMs: TEN_MIN });
    queue.enqueueNotice('info b', 'seat-mail', { msgId: 402, passive: true, digestWindowMs: TEN_MIN });
    advance(TEN_MIN);
    queue.enqueueNotice('request c', 'seat-mail', { msgId: 403, mailClass: 'P1', mailIntent: 'request' });
    const drained = queue.drainNotices();
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([403, 401, 402]);
  });

  test('a passive row without a window keeps the old rule (seat idle ripens it at once)', () => {
    const { queue } = opQueue();
    queue.enqueueNotice('info old', 'seat-mail', { msgId: 501, passive: true });
    expect(queue.autoDispatchCount).toBe(0);
    queue.setSeatIdle(true);
    expect(queue.autoDispatchCount).toBe(1);
  });

  test('a window is ignored on a row that is not passive (an action mail is never delayed)', () => {
    const { queue } = opQueue();
    queue.enqueueNotice('request', 'seat-mail', { msgId: 601, digestWindowMs: TEN_MIN });
    expect(queue.autoDispatchCount).toBe(1);
    expect(queue.logicalItems[0]!.digestWindowMs).toBeUndefined();
  });
});

describe('SEAT-QUEUE-PRIORITY-LANES ① — a steered mail inside a five-mail slot leaves the queue', () => {
  test('the third mail of one physical slot is found by msgId and its cancel keeps the other four', () => {
    const { queue } = opQueue();
    for (let i = 1; i <= 5; i += 1) queue.enqueueNotice(`mail ${i}`, 'seat-mail', { msgId: 700 + i });
    expect(queue.items).toHaveLength(1);
    expect(queuedNoticesMatching({ items: queue.items }, { source: 'seat-mail', msgId: 703 })).toEqual([]);
    const wanted = queuedNoticesMatching(queue, { source: 'seat-mail', msgId: 703 });
    expect(wanted.map((item) => item.msgId)).toEqual([703]);
    queue.cancel(wanted[0]!.id, 'mid-turn-carried');
    const drained = queue.drainNotices();
    expect(drained.kind === 'notices' ? drained.notices.map((n) => n.msgId) : []).toEqual([701, 702, 704, 705]);
  });
});

describe('SEAT-QUEUE-PRIORITY-LANES — a P1 joins the next turn boundary of a busy OP (steward-mail.yaml lanes)', () => {
  const mail = (id: string, extra: Partial<QueueClassItem> = {}): QueueClassItem =>
    ({ id, text: `mail ${id}`, kind: 'notice', source: 'seat-mail', enqueuedAt: 0, ...extra });
  const base = { waits: NO_WAITS, workInProgress: true, continuationsWhileHolding: 0, awaitingStartSince: null, continuationTried: false, opBatch: true };

  test('the shipped policy: p1JoinWithinSeconds 0', () => {
    expect(readStewardMailPolicy().lanes).toEqual({ p1JoinWithinMs: 0 });
  });

  test('with the policy cap 0, a request 1 s old goes at the first turn boundary even while OP\'s own work is open', () => {
    const items = [mail('r', { mailClass: 'P1', mailIntent: 'request', mailKind: 'request' })];
    expect(decideIdleQueue({ ...base, items, now: 1_000, opBatchActionMaxMs: 0 })).toEqual({ kind: 'release', reason: 'action-due' });
    // Without the policy value the old 3-min cap holds (continuation first).
    expect(decideIdleQueue({ ...base, items, now: 1_000 })).toEqual({ kind: 'continue', heldIds: ['r'] });
  });

  test('info alone never releases on the P1 rule (it rides the digest window)', () => {
    const items = [mail('i', { mailClass: 'P2', mailIntent: 'info', mailKind: 'report', passive: true })];
    expect(decideIdleQueue({ ...base, items, now: 1_000, opBatchActionMaxMs: 0 })).toEqual({ kind: 'continue', heldIds: ['i'] });
  });

  test('a crown mail mid-turn steers now in the OP batch; a request is held for the boundary', () => {
    const ff = createQueueFinishFirst({ now: () => 5_000, opBatch: true, opBatchActionMaxMs: 0 });
    const crown = mail('c', { mailClass: 'P0', mailIntent: 'request', mailKind: 'request', mailRank: 0 });
    const request = mail('r', { mailClass: 'P1', mailIntent: 'request', mailKind: 'request' });
    expect(ff.holding()).toBe(true);
    expect(midTurnMailAction(crown, ff.classify(crown), ff.holding(), 5_000)).toEqual({ kind: 'steer-now' });
    expect(midTurnMailAction(request, ff.classify(request), ff.holding(), 5_000)).toEqual({ kind: 'held' });
  });
});
