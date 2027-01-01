import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { isRepairParkedNote, pickTrain, serveQueue, reconcileRepairQueue, repairParkedHead, type QueueLine, type RepairQueueUpdate } from './queue.js';

test('a hung normal intake PR does not hold an unrelated PR', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  policy.intake.stallSec = 0.1;
  const queue = memoryQueue([{ pr: 101, note: '' }, { pr: 102, note: '' }]);
  const events: Record<string, unknown>[] = [];
  const pick = pickTrain({
    queue, ledger: row => events.push(row), wait: async () => {}, runTrain: async () => emptyTrainResult(),
    resolve: async prs => prs.includes(101) ? await new Promise<never>(() => {}) : {
      cars: prs.map(pr => ({ pr, head: MEMO, files: [`${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true })), skipped: [],
    },
  }, policy, new Set(), new Set());
  const cars = await Promise.race([pick, Bun.sleep(600).then(() => null)]);
  expect(cars?.map(car => car.pr)).toEqual([102]);
  expect(events.some(row => row.event === 'train.intake-unreadable' && row.pr === 101)).toBe(true);
  expect(queue.rows.map(row => row.pr)).toEqual([101]);
});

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

test('transient park deadline survives repeats, refuses mismatched heads and permanent parks', () => {
  const q = memoryQueue([{ pr: 1, note: `parked: repair-lane head=${PARK}` }]);
  const update: RepairQueueUpdate = { pr: 1, kind: 'retry-after', head: PARK, at: '2026-12-10T04:45:00.000Z' };
  expect(reconcileRepairQueue(q, [update])).toBe(1);
  expect(reconcileRepairQueue(q, [{ ...update, at: '2026-12-10T05:45:00.000Z' }])).toBe(0);
  expect(isRepairParkedNote(q.rows[0]!.note, Date.parse('2026-12-10T04:44:59.999Z'))).toBe(true);
  expect(isRepairParkedNote(q.rows[0]!.note, Date.parse('2026-12-10T04:45:00.000Z'))).toBe(false);
  expect(isRepairParkedNote('parked: repair-lane head=abc retry-after=broken', 0)).toBe(true);
  expect(isRepairParkedNote(`parked: repair-lane unrepairable: x head=${PARK} retry-after=2026-12-10T04:45:00.000Z`, Date.parse('2027-01-01'))).toBe(true);
  const wrong = memoryQueue([{ pr: 1, note: `parked: repair-lane head=${NEXT}` }]);
  expect(reconcileRepairQueue(wrong, [update])).toBe(0);
  const permanent = memoryQueue([{ pr: 1, note: `parked: repair-lane needs-rebuild: x head=${PARK}` }]);
  expect(reconcileRepairQueue(permanent, [update])).toBe(0);
});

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

test('freshness selects the window but leverage orders its cars', async () => {
  const base = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  // source: graphs/policies/land-train.yaml — exercise a deliberately small resolution window.
  const policy = { ...base, train: { ...base.train, freshFirst: 1 }, intake: { ...base.intake, window: 3 } };
  const queue = memoryQueue([
    { pr: 1, note: 'green=2026-12-24T01:00Z' },
    { pr: 2, note: 'green=2026-12-24T02:00Z' },
    { pr: 3, note: 'green=2026-12-24T03:00Z' },
  ]);
  const seen: number[][] = [[]], batches: number[][] = [];
  const train = await pickTrain({
    queue,
    resolve: async prs => {
      seen[0]!.push(...prs);
      batches.push([...prs]);
      return { cars: prs.map(pr => ({ pr, head: String(pr), files: [`src/file${pr}.ts`], changedLines: 1, priorRefusals: 0,
        receipt: 'green', leverage: { p0: false, score: pr === 1 ? 30 : pr === 2 ? 20 : 10, reasons: [] } })), skipped: [] };
    },
    runTrain: async () => emptyTrainResult(), ledger: () => {}, wait: async () => {},
  }, policy, new Set(), new Set());
  expect(seen[0]).toEqual([3, 1, 2]);
  expect(batches).toEqual([[3], [1], [2]]);
  expect(train.map(car => car.pr)).toEqual([1, 2, 3]);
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

test('CAUSE-ELSEWHERE-6B41CA09AC: oldest-car fairness does not place a lower-leverage car ahead of a higher-leverage car after score sort', async () => {
  const base = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const policy = { ...base, train: { ...base.train, maxCars: 5, minCars: 1, freshFirst: 2 } };
  const lines: QueueLine[] = [
    { pr: 201, note: 'green=2026-12-24T04:00Z' },
    { pr: 202, note: 'green=2026-12-24T03:00Z' },
    { pr: 203, note: 'green=2026-12-24T02:00Z' },
    { pr: 101, note: 'green=2026-12-24T01:00Z' },
  ];
  const queue = memoryQueue(lines);
  const picked = await pickTrain({
    queue,
    resolve: async (prs) => ({
      cars: prs.map((pr) => ({
        pr,
        head: MEMO,
        files: [`src/f-${pr}.ts`],
        changedLines: 1,
        priorRefusals: 0,
        receipt: 'green',
        leverage: { score: pr === 101 ? 10 : 100, reasons: [], p0: false },
      })),
      skipped: [],
    }),
    runTrain: async () => emptyTrainResult(),
    ledger: () => {},
    wait: async () => {},
  }, policy, new Set(), new Set());
  expect(picked.map((c) => c.pr)).toEqual([201, 202, 203, 101]);
});
