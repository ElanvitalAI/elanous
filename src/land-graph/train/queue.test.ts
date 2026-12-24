import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { pickTrain, serveQueue, reconcileRepairQueue, repairParkedHead, type QueueLine, type RepairQueueUpdate } from './queue.js';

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

test('QUEUE-ONE-DOOR: one canonical row, replacement, and legacy refusal', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { enqueueCanonical, refuseLegacyQueueWrite } = await import('./queue.js');
  const dir = mkdtempSync(join(tmpdir(), 'queue-door-'));
  try {
    const queue = join(dir, 'hq-lane.queue');
    const legacy = join(dir, 'land-queue.tsv');
    writeFileSync(queue, '');
    writeFileSync(`${queue}.lk`, '');
    writeFileSync(`${queue}.lock`, '');
    writeFileSync(legacy, '');
    expect(enqueueCanonical(queue, { pr: 43780, note: 'OP CELL · receipt · review head=old' }).ok).toBe(true);
    expect(enqueueCanonical(queue, { pr: 43780, note: 'OP CELL · receipt · review head=new' }).ok).toBe(true);
    expect(readFileSync(queue, 'utf8')).toBe('43780|OP CELL · receipt · review head=new\n');
    expect(readFileSync(legacy, 'utf8')).toBe('');
    expect(refuseLegacyQueueWrite().ok).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('a designated car stops and retains its original queue line if the arbiter disappears', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const queue = memoryQueue([{ pr: 1, note: 'waiting' }]);
  const events: Record<string, unknown>[] = [];
  let started = false;
  const result = await serveQueue({
    queue,
    departureLease: () => started
      ? { run: false, reason: 'lease-unavailable' }
      : { run: true, reason: 'dr-drill-designated', drill_run_id: 'fixture', generation: 13, drillDrainMs: 25 },
    resolve: async () => ({
      cars: [{ pr: 1, head: MEMO, files: ['car.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' }],
      skipped: [],
    }),
    async runTrain(_cars, hooks) {
      started = true;
      const signal = hooks?.signal;
      if (!signal) throw new Error('DR train missing cancellation signal');
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return emptyTrainResult();
    },
    ledger: row => { events.push(row); },
    wait: () => Bun.sleep(10),
    stop: () => started,
  }, policy);
  expect(result.requeued).toEqual([]);
  expect(queue.rows).toEqual([{ pr: 1, note: 'waiting' }]);
  expect(events.map(row => row.event)).toContain('train.dr-drill-drain-abort');
  expect(events.map(row => row.event)).not.toContain('train.dr-drill-released');
});

test('a definitive skip after lease transfer leaves the queue intact', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const queue = memoryQueue([{ pr: 1, note: 'waiting' }]);
  let transferred = false;
  await pickTrain({
    queue,
    departureLease: () => ({ run: !transferred, reason: transferred ? 'not-holder' : 'holder' }),
    async resolve() {
      transferred = true;
      return { cars: [], skipped: [{ pr: 1, why: 'closed' }] };
    },
    runTrain: async () => emptyTrainResult(),
    ledger: () => {},
    wait: async () => {},
  }, policy, new Set(), new Set());
  expect(queue.rows).toEqual([{ pr: 1, note: 'waiting' }]);
});

test('FRESH-GREEN-FIRST: the newest lines first, one of the oldest after so many, parents before what rides behind them', async () => {
  const { freshFirst } = await import('./queue.js'), lines = [4, 1, 6, 2, 5, 3].map(pr => ({ pr, note: `p1 receipt=x green=2026-12-24T0${pr}:00Z · unparked: backoff over` }));
  const order = (run: number, parents: [number, number][] = []) => freshFirst(lines, 2, new Map(parents), run).order.map(l => l.pr);
  expect(order(0)).toEqual([6, 5, 1, 4, 3, 2]); expect(order(2)).toEqual([1, 6, 5, 2, 4, 3]);
  expect(order(0, [[6, 2], [2, 6]])).toHaveLength(6);   // two that name each other do not go round
  expect(order(0, [[6, 2]])).toEqual([2, 6, 5, 1, 4, 3]); 
  // no time = an old one, in the order of the file
  expect(freshFirst([{ pr: 9, note: 'pr-triage' }, ...lines, { pr: 8, note: '' }], 2, new Map()).order.map(l => l.pr)).toEqual([6, 5, 9, 4, 3, 8, 2, 1]);
  expect(freshFirst([{ pr: 9, note: '' }, { pr: 8, note: '' }], 2, new Map()).order.map(l => l.pr)).toEqual([9, 8]);
  expect(freshFirst([], 2, new Map()).order).toEqual([]);
});
