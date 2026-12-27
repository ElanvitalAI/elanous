import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { landTrainQueuePath, lastTimedParks, serveQueue, type QueueLine } from './queue.js';

test('queue path accepts an empty environment or an explicit override', () => {
  expect(landTrainQueuePath('/state', {})).toBe('/state/land-graph/train/hq-lane.queue');
  expect(landTrainQueuePath('/state', { LAND_TRAIN_QUEUE: '/other/queue' })).toBe('/other/queue');
});

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const head = 'a'.repeat(40);

test('timed parks clear on a new take or unpark and malformed records fail closed', () => {
  const park = { event: 'train.parked', pr: 101, head, why: 'hold: transient', until: '1970-01-01T00:00:10.000Z' };
  const jsonl = (...rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n');
  expect([...lastTimedParks(jsonl(park, park))]).toEqual([[101, { head, why: 'transient', until: 10000 }]]);
  expect([...lastTimedParks(jsonl(park, { event: 'train.take', prs: [101] }))]).toEqual([]);
  expect([...lastTimedParks(jsonl(park, { event: 'train.unpark-drop', pr: 101 }))]).toEqual([]);
  expect([...lastTimedParks(jsonl({ ...park, until: 'unknown' }))]).toEqual([]);
  expect(() => lastTimedParks(jsonl(park) + '\n{"event":')).toThrow('malformed train ledger');
});

test('park age survives restart only for a known matching park', () => {
  const park = { event: 'train.parked', pr: 101, head, why: 'hold: transient', until: '1970-01-01T00:00:10.000Z', at: '1970-01-01T00:00:01.000Z' };
  const lines = (...rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n');
  expect(lastTimedParks(lines(park)).get(101)).toEqual({ head, why: 'transient', until: 10000, at: 1000 });
  expect(lastTimedParks(lines(park, { ...park, event: 'train.park-renew', at: '1970-01-01T00:00:02.000Z' })).get(101)?.at).toBe(1000);
  expect(lastTimedParks(lines(park, { ...park, event: 'train.park-renew', head: 'b'.repeat(40) })).get(101)?.at).toBeUndefined();
  expect(lastTimedParks(lines({ ...park, at: 'unknown' })).get(101)?.at).toBeUndefined();
  expect(lastTimedParks(lines(park, { event: 'train.unpark', pr: 101 }, { ...park, at: '1970-01-01T00:00:03.000Z' })).get(101)?.at).toBe(3000);
});

test('a renewal without a prior park or head is ignored', () => {
  expect([...lastTimedParks(JSON.stringify({ event: 'train.park-renew', pr: 101, why: 'hold: transient', until: '1970-01-01T00:00:10.000Z' }))]).toEqual([]);
});

test('a restarted serve retains a queued park until its recorded backoff expires', async () => {
  const ledger = JSON.stringify({ event: 'train.parked', pr: 101, head, why: 'hold: transient', until: '1970-01-01T00:00:10.000Z' }) + '\n';
  let lines: QueueLine[] = [{ pr: 101, note: 'parked: transient' }];
  let now = 0; const departures: number[] = [];
  await serveQueue({
    queue: { read: () => lines, take: prs => { lines = lines.filter(q => !prs.includes(q.pr)); }, requeue: rows => { lines = [...rows, ...lines]; } },
    recentTimedParks: () => lastTimedParks(ledger),
    resolve: async prs => ({ cars: prs.map(pr => ({ pr, head, files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
    runTrain: async () => { departures.push(now); return { ...emptyTrainResult(), status: 'done', landed: [{ pr: 101, head, train: 1 }] }; },
    ledger: () => {}, now: () => now, wait: async () => { now += 1000; }, stop: () => departures.length > 0 || now > 12000,
  }, { ...policy, intake: { ...policy.intake, workers: 1, idleSec: 1 } });
  expect(departures).toEqual([10000]);
  expect(lines).toEqual([]);
});
