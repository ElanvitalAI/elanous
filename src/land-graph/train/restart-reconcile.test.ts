import { describe, expect, test } from 'bun:test';
import { reconcileRestartQueue, type QueueLine, type QueueStore } from './queue.js';

const now = Date.parse('2026-12-23T12:00:00.000Z');
const row = (at: string, value: Record<string, unknown>) => JSON.stringify({ at, ...value });

function store(initial: QueueLine[]) {
  let lines = [...initial];
  const queue: QueueStore & { raw: () => QueueLine[] } = {
    read: () => [...lines],
    take: () => {},
    requeue: (back) => { lines = [...back, ...lines]; },
    transact: (update) => {
      const before = lines.map(line => `${line.pr}|${line.note}`).join('\n');
      const next = update(before);
      if (next !== undefined) lines = next.split('\n').filter(Boolean).map(line => {
        const [pr, ...note] = line.split('|');
        return { pr: Number(pr), note: note.join('|') };
      });
      return true;
    },
    raw: () => [...lines],
  };
  return queue;
}

describe('serve restart reconciliation', () => {
  test('requeues recent in-flight and parked PRs, but not landed, stale, or already queued work', () => {
    const queue = store([{ pr: 70004, note: 'delivered-before-restart' }]);
    const ledger = [
      row('2026-12-23T08:00:00.000Z', { event: 'train.take', prs: [70001, 70002] }),
      row('2026-12-23T08:30:00.000Z', { event: 'train.parked', pr: 70002, head: 'b'.repeat(40), why: 'needs-merge: review' }),
      row('2026-12-23T09:00:00.000Z', { event: 'train.take', prs: [70003] }),
      row('2026-12-23T09:30:00.000Z', { event: 'train.landed', pr: 70003, head: 'c'.repeat(40) }),
      row('2026-12-23T07:59:59.999Z', { event: 'train.take', prs: [70005] }),
    ].join('\n');

    const result = reconcileRestartQueue(queue, ledger, now);

    expect(result).toEqual({ requeued: [70001, 70002], alreadyQueued: [], windowMs: 4 * 60 * 60 * 1000 });
    expect(queue.raw().map(line => line.pr)).toEqual([70001, 70002, 70004]);
    expect(queue.raw().map(line => line.note)).toEqual([
      'restart-recovered: in-flight train',
      'restart-recovered: parked @bbbbbbbbbbbb',
      'delivered-before-restart',
    ]);
  });

  test('terminal outcomes do not erase later takes or unrelated in-flight cars', () => {
    const queue = store([]);
    const ledger = [
      row('2026-12-23T11:55:00.000Z', { event: 'train.take', prs: [70121, 70122, 70123, 70124] }),
      row('2026-12-23T11:56:00.000Z', { event: 'train.serve-done', refused: [70121], culprits: [70122], landed: [70123] }),
      row('2026-12-23T11:57:00.000Z', { event: 'train.take', prs: [70121] }),
    ].join('\n');
    expect(reconcileRestartQueue(queue, ledger, now).requeued).toEqual([70124, 70121]);
    expect(queue.raw().map(line => line.pr)).toEqual([70124, 70121]);
  });

  test('requeues a parked PR renewed within the four-hour window', () => {
    const queue = store([]);
    const ledger = row('2026-12-23T11:59:00.000Z', { event: 'train.park-renew', pr: 70008, head: 'd'.repeat(40), why: 'hold: review' });
    expect(reconcileRestartQueue(queue, ledger, now).requeued).toEqual([70008]);
    expect(queue.raw().map(line => line.pr)).toEqual([70008]);
  });

  test('is idempotent when two restart paths reconcile the same durable queue', () => {
    const queue = store([]);
    const ledger = row('2026-12-23T11:59:00.000Z', { event: 'train.take', prs: [70006] });

    expect(reconcileRestartQueue(queue, ledger, now).requeued).toEqual([70006]);
    expect(reconcileRestartQueue(queue, ledger, now).requeued).toEqual([]);
    expect(queue.raw().map(line => line.pr)).toEqual([70006]);
  });

  test('does not turn a malformed ledger into an empty successful recovery', () => {
    expect(() => reconcileRestartQueue(store([]), 'not-json\n', now)).toThrow('Cannot reconcile serve restart');
  });

  test('does not turn an unavailable queue lock into a successful recovery', () => {
    const queue = store([]);
    queue.transact = () => false;
    expect(() => reconcileRestartQueue(queue, row('2026-12-23T11:59:00.000Z', { event: 'train.take', prs: [70007] }), now))
      .toThrow('queue lock unavailable');
  });
});
