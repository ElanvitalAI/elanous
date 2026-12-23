import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { lastTimedParks, serveQueue, type QueueLine } from './queue.js';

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
