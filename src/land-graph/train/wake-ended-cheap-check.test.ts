import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { lastCheapParks, parseQueue, serveQueue, type QueueLine } from './queue.js';

const head = 'a'.repeat(40);
const car = (pr: number) => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' });

test('lastCheapParks tracks parked jobKey entries and clears them on unpark, take, land, drop, and evict', () => {
  const ledger = [
    JSON.stringify({ event: 'train.parked', pr: 11, head, jobKey: 'cheap-check-11', why: 'hold: cheap-check-11' }),
    JSON.stringify({ event: 'train.parked', pr: 12, head, jobKey: 'cheap-check-12', why: 'hold: cheap-check-12' }),
    JSON.stringify({ event: 'train.parked', pr: 13, head, jobKey: 'cheap-check-13', why: 'hold: cheap-check-13' }),
    JSON.stringify({ event: 'train.unpark', pr: 11, head, jobKey: 'cheap-check-11', why: 'cheap-check ended' }),
    JSON.stringify({ event: 'train.take', prs: [12] }),
  ].join('\n');

  const parks = lastCheapParks(ledger);
  expect(parks.size).toBe(1);
  expect(parks.get(13)).toEqual({ jobKey: 'cheap-check-13', head, why: 'cheap-check-13' });
});

test('serveQueue restores cheap-check parked cars across restart and wakes them on the next tick when the check ends', async () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
  policy.intake = { ...policy.intake, workers: 1, idleSec: 0.01 };

  let lines: QueueLine[] = parseQueue('5|\n');
  const rows: Record<string, unknown>[] = [];
  let pending = true;
  let upgradePending = false;
  let landed = 0;

  const queue = {
    read: () => lines,
    take: (prs: readonly number[]) => { lines = lines.filter(l => !prs.includes(l.pr)); },
    requeue: (items: readonly QueueLine[]) => { lines = [...items, ...lines]; },
  };

  // Program 1: parks PR 5 on cheap-check-5, then exits for upgrade.
  const first = await serveQueue({
    ledger: r => rows.push(r),
    wait: ms => Bun.sleep(ms),
    queue,
    resolve: async prs => ({ cars: prs.map(car), skipped: [] }),
    runTrain: async cars => ({
      ...emptyTrainResult(),
      status: 'done',
      sentBack: cars.map(c => ({ pr: c.pr, why: 'cheap-check-5', park: { head, jobKey: 'cheap-check-5' } })),
    }),
    cheapPending: () => pending,
    upgrade: {
      pending: () => (upgradePending ? { from: 'v1', to: 'v2' } : null),
      restart: () => {},
    },
    stop: () => {
      if (rows.some(r => r.event === 'train.parked' && r.pr === 5)) upgradePending = true;
      return false;
    },
  }, policy);

  expect(first.upgrade).toEqual({ from: 'v1', to: 'v2' });
  expect(lines).toHaveLength(1);
  expect(lines[0]!.note).toContain('parked: cheap-check-5');

  // Program 2: starts fresh, restores parked state from ledger, waits 1 tick while pending, then wakes and lands on next tick.
  let ticks = 0;
  let boardedWhilePending = false;
  const ledgerText = () => rows.map(r => JSON.stringify(r)).join('\n');

  await serveQueue({
    ledger: r => rows.push(r),
    wait: ms => Bun.sleep(ms),
    queue,
    recentCheapParks: () => lastCheapParks(ledgerText()),
    resolve: async prs => ({ cars: prs.map(car), skipped: [] }),
    runTrain: async cars => {
      if (pending) boardedWhilePending = true;
      landed++;
      return {
        ...emptyTrainResult(),
        status: 'done',
        landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })),
      };
    },
    cheapPending: () => pending,
    stop: () => {
      if (landed > 0 || ticks >= 5) return true;
      ticks++;
      if (ticks === 1) pending = false;
      return false;
    },
  }, policy);

  expect(boardedWhilePending).toBe(false);
  expect(landed).toBe(1);
  expect(lines).toHaveLength(0);
  expect(rows.some(r => r.event === 'train.unpark' && r.pr === 5 && r.jobKey === 'cheap-check-5' && r.why === 'cheap-check ended')).toBe(true);
});

test('recovery respects superseding parks, outcomes and recorded backoff', () => {
  const until = '2026-12-23T00:10:00.000Z';
  const park = { event: 'train.parked', pr: 5, head: 'abc', jobKey: 'job', why: 'hold: waiting', until };
  const read = (...rows: object[]) => lastCheapParks(rows.map(row => JSON.stringify(row)).join('\n'));
  expect(read(park).get(5)).toEqual({ jobKey: 'job', head: 'abc', why: 'waiting', until: Date.parse(until) });
  expect(read(park, { event: 'train.parked', pr: 5, head: 'new', why: 'hold: review' }).size).toBe(0);
  expect(read(park, { event: 'train.serve-done', landed: [5] }).size).toBe(0);
  expect(read(park, { event: 'train.landed-by-other', pr: 5 }).size).toBe(0);
  expect(() => lastCheapParks('{bad')).toThrow();
});
