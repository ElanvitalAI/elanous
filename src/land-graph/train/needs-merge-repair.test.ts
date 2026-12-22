// The needs-merge edge of the serve queue: a parked car (conflicts with main) goes to the repair port (the smart-merge graph) once
// per head; its merged head comes back through unpark and is requeued. Fake ports only (no git · no GitHub).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { serveQueue, type ServeDeps } from './queue.js';
import type { TrainRunResult } from './body.js';
import type { Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40);
const result = (over: Partial<TrainRunResult>): TrainRunResult =>
  ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], ...over }) as TrainRunResult;

function world(repairOutcome: 'merged' | 'needs-human') {
  let lines = [{ pr: 7, note: 'x' }];
  let head = OLD; let ticks = 0; const events: Record<string, unknown>[] = []; const repairs: { pr: number; head: string }[] = []; const runs: number[][] = [];
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } } as ServeDeps['queue'],
    resolve: async (prs) => ({ cars: prs.map((pr) => ({ pr, head, files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'r' }) as Car), skipped: [] }),
    runTrain: async (cars) => {
      runs.push(cars.map((c) => c.pr));
      return cars[0]!.head === OLD ? result({ sentBack: [{ pr: 7, why: 'merge-tree conflict with main', park: { head: OLD } }] })
        : result({ landed: [{ pr: 7, head: NEW, train: 1 }] });
    },
    repair: async (car) => { repairs.push(car); if (repairOutcome === 'merged') head = NEW; return { outcome: repairOutcome, ...(repairOutcome === 'merged' ? { head: NEW } : {}) }; },
    ledger: (e) => { events.push(e); },
    wait: async () => { ticks++; },
    now: () => 0,
    stop: () => events.some((e) => e.event === 'train.serve-done' && (e.landed as number[]).includes(7)) || ticks > 5,
  };
  return { deps, events, repairs, runs };
}

describe('serve queue · needs-merge → smart-merge → unpark', () => {
  test('a parked car is repaired once and its merged head lands', async () => {
    const w = world('merged');
    const sum = await serveQueue(w.deps, policy);
    expect(w.repairs).toEqual([{ pr: 7, head: OLD }]);
    expect(w.events.map((e) => e.event)).toContain('train.repaired');
    expect(w.events.some((e) => e.event === 'train.unpark' && e.head === NEW)).toBe(true);
    expect(sum.landed).toEqual([7]);
  });
  test('a repair that fails is not retried on the same head', async () => {
    const w = world('needs-human');
    await serveQueue(w.deps, policy);
    expect(w.repairs.length).toBe(1);
    expect(w.runs.length).toBe(1);
  });
});

test('freshness diversion already handed to the repair lane bypasses the queue breaker and repair hook', async () => {
  const w = world('merged');
  const strikes: string[] = [];
  w.deps.breaker = {
    blockedUntil: () => 0,
    get: () => undefined,
    clear: () => {},
    strike: (subject: string) => { strikes.push(subject); throw new Error('diverted heads must not strike'); },
  } as unknown as NonNullable<ServeDeps['breaker']>;
  w.deps.runTrain = async () => result({
    status: 'failed',
    staleDiverts: [{ pr: 7, head: OLD, behind: 200, ageH: 7, why: 'behind', detail: 'fixture' }],
  });
  w.deps.stop = () => true;
  const sum = await serveQueue(w.deps, policy);
  expect(w.deps.queue.read()).toEqual([{ pr: 7, note: `x · parked: repair-lane head=${OLD} (behind)` }]);
  expect([sum.requeued, sum.parked, w.repairs, strikes]).toEqual([[], [], [], []]);
});
