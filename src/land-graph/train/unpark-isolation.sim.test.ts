import { expect, test } from 'bun:test';
import { replayUnreadHold } from '../../ux-sim/sim-world/supervisors/heal-fix-landing-rate-below-target-2612230710.js';
import { readFileSync } from 'node:fs';
import { parseLandTrainPolicy } from './plan.js';
import { pickTrain, serveQueue, type QueueLine, type ServeDeps } from './queue.js';
import { emptyTrainResult } from './body.js';

test('an unreadable parked PR does not prevent another expired hold from retrying', async () => {
  const { events, landed } = await replayUnreadHold();
  expect(landed).toEqual([102]);
  expect(events.some(e => e.event === 'train.unpark-error' && e.pr === 101)).toBe(true);
  expect(events.some(e => e.event === 'train.unpark' && e.pr === 102)).toBe(true);
  expect(events.some(e => e.event === 'train.unpark' && e.pr === 101 && e.why === 'expired; read unknown')).toBe(true);
}, 30_000);

test('an empty parked PR read is unknown and does not prevent another retry', async () => {
  const { events, landed } = await replayUnreadHold('empty');
  expect(landed).toEqual([102]);
  expect(events.some(e => e.event === 'train.unpark-error' && e.pr === 101 && e.error === 'resolver returned no result for PR')).toBe(true);
  expect(events.some(e => e.event === 'train.unpark' && e.pr === 101 && e.why === 'expired; read unknown')).toBe(true);
}, 30_000);

test('a hung parked PR does not prevent another expired hold from retrying', async () => {
  const result = await Promise.race([replayUnreadHold('hang'), new Promise<null>(r => setTimeout(() => r(null), 25_000))]);
  expect(result?.landed).toEqual([102]);
  expect(result?.events.some(e => e.event === 'train.unpark-error' && e.pr === 101)).toBe(true);
  expect(result?.events.some(e => e.event === 'train.unpark' && e.pr === 101 && e.why === 'expired; read unknown')).toBe(true);
}, 30_000);

test('handoff leaves mixed intake intact and concurrent picks share the unknown read', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  policy.intake.stallSec = 10;
  let lines: QueueLine[] = [{ pr: 101, note: 'expired; read unknown' }, { pr: 102, note: '' }];
  const calls: number[][] = [], events: Record<string, unknown>[] = [];
  let wake!: () => void;
  const handoffWake = new Promise<void>(resolve => { wake = resolve; });
  let finish!: (value: { cars: []; skipped: [] }) => void;
  const pending = new Promise<{ cars: []; skipped: [] }>(resolve => { finish = resolve; });
  const queue = {
    read: () => lines.slice(),
    take: (prs: readonly number[]) => { lines = lines.filter(line => !prs.includes(line.pr)); },
    requeue: (back: readonly QueueLine[]) => { lines.push(...back); },
  };
  const deps: ServeDeps = {
    queue, ledger: e => events.push(e), wait: async () => {}, runTrain: async () => emptyTrainResult(),
    resolve: async prs => { calls.push([...prs]); return prs.includes(101) ? pending : { cars: [], skipped: [] }; },
    handoff: { reserve: () => { throw new Error('not used'); }, release: async () => true, intake: () => {}, composed: () => {}, wake: handoffWake },
  };
  const first = pickTrain(deps, policy, new Set(), new Set());
  const second = pickTrain(deps, policy, new Set(), new Set());
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(calls.filter(prs => prs.includes(101))).toEqual([[101]]);
  expect(calls.filter(prs => prs.includes(102))).toEqual([[102]]);
  wake();
  expect(await first).toEqual([]);
  expect(await second).toEqual([]);
  expect(lines).toEqual([{ pr: 101, note: 'expired; read unknown' }, { pr: 102, note: '' }]);
  expect(events.filter(e => e.event === 'train.drain-left-read')).toHaveLength(2);
  finish({ cars: [], skipped: [] });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(lines).toEqual([{ pr: 101, note: 'expired; read unknown' }, { pr: 102, note: '' }]);
});

test('snapshot keeps a pending hold aside while an expired unreadable hold returns to intake', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  policy.intake.workers = 1;
  let time = 0, runs = 0;
  let lines: QueueLine[] = [{ pr: 101, note: '' }, { pr: 102, note: '' }];
  const events: Record<string, unknown>[] = [], reads: number[][] = [];
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await serveQueue({
    now: () => time,
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); }, settle: (prs, back, allowed) => { if (!allowed()) return false; lines = [...lines.filter(l => !prs.includes(l.pr)), ...back]; return true; } },
    headsNow: prs => new Map(prs.map(pr => [pr, head])),
    cheapPending: () => true,
    resolve: async prs => {
      reads.push([...prs]);
      if (runs && prs.includes(102)) throw new Error('unreadable');
      return { cars: prs.map(pr => ({ pr, head, files: [`${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true })), skipped: [] };
    },
    runTrain: async cars => {
      runs++;
      const result = emptyTrainResult(); result.status = 'done';
      result.sentBack.push(...cars.map(c => ({ pr: c.pr, why: 'waiting', park: c.pr === 101 ? { head, jobKey: 'pending', until: 1_000_000_000 } : { head, backoff: true } })));
      return result;
    },
    ledger: e => events.push(e),
    wait: async () => { time += 10_000; await new Promise<void>(r => setImmediate(r)); },
    stop: () => events.some(e => e.event === 'train.unpark' && e.pr === 102) || time > 2_000_000,
  }, policy);
  expect(events.some(e => e.event === 'train.unpark' && e.pr === 102 && e.why === 'expired; read unknown')).toBe(true);
  expect(reads.filter(prs => prs.includes(101))).toEqual([[101]]);
  expect(reads.filter(prs => prs.includes(102)).every(prs => prs.length === 1)).toBe(true);
  expect(reads.some(prs => prs.length === 1 && prs[0] === 102)).toBe(true);
});
