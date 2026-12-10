import { describe, expect, test } from 'bun:test';
import { reconcileRepairQueue, repairParkedHead, type QueueLine, type RepairQueueUpdate } from './queue.js';

const MEMO = 'aaaaaaaaaaaa';
const PARK = 'bbbbbbbbbbbb';
const NEXT = 'cccccccccccc';

function memoryQueue(lines: QueueLine[]) {
  const rows = lines.map((row) => ({ ...row }));
  return {
    rows,
    read: () => rows.map((row) => ({ ...row })),
    take(prs: number[]) {
      const drop = new Set(prs);
      for (let i = rows.length - 1; i >= 0; i--) if (drop.has(rows[i]!.pr)) rows.splice(i, 1);
    },
    requeue(back: QueueLine[]) { rows.unshift(...back.map((row) => ({ ...row }))); },
  };
}

describe('REPAIR-PARKED-HEAD-READS-PARK', () => {
  test('C1: reads the head= after parked: repair-lane and ignores the memo head=', () => {
    const note = `head=${MEMO} receipt=43723-old · parked: repair-lane head=${PARK} (conflict)`;
    expect(repairParkedHead(note)).toBe(PARK);
  });

  test('C2: a repaired outcome matching the park head requeues even when the memo head differs', () => {
    const q = memoryQueue([{ pr: 43723, note: `head=${MEMO} · parked: repair-lane head=${PARK}` }]);
    const update: RepairQueueUpdate = { pr: 43723, kind: 'repaired', oldHead: PARK, newHead: NEXT };
    expect(reconcileRepairQueue(q, [update])).toBe(1);
    expect(q.rows).toEqual([{ pr: 43723, note: `head=${MEMO} · requeued: repaired head=${NEXT}` }]);
  });

  test('E1: an unrepairable note still yields the tail head=', () => {
    expect(repairParkedHead(`parked: repair-lane unrepairable: semantic conflict head=${PARK}`)).toBe(PARK);
  });

  test('E2: a line without a park marker keeps the first head= read', () => {
    expect(repairParkedHead(`head=${MEMO} receipt=43723-old`)).toBe(MEMO);
  });
});
