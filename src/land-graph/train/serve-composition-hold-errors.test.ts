import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { serveQueue, type QueueLine } from './queue.js';

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));

function fixture() {
  const original = { pr: 101, note: 'operator memo' };
  const rows: QueueLine[] = [original];
  const takes: number[][] = [];
  const starts: number[][] = [];
  const events: Record<string, unknown>[] = [];
  let resolves = 0;
  const deps = {
    queue: {
      read: () => rows.map(row => ({ ...row })),
      take: (prs: number[]) => { takes.push([...prs]); for (let i = rows.length - 1; i >= 0; i--) if (prs.includes(rows[i]!.pr)) rows.splice(i, 1); },
      requeue: (more: QueueLine[]) => { rows.unshift(...more); },
    },
    async resolve(prs: readonly number[]) {
      resolves++;
      return { cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: ['car.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] };
    },
    async runTrain(cars: readonly { pr: number }[]) { starts.push(cars.map(car => car.pr)); return { ...emptyTrainResult(), status: 'done' as const }; },
    ledger: (event: Record<string, unknown>) => events.push(event),
    wait: async () => {},
    stop: () => true,
  };
  return { original, rows, takes, starts, events, deps, resolves: () => resolves };
}

test('hold read error at pick fails closed and a later healthy read recovers', async () => {
  const f = fixture();
  await serveQueue({ ...f.deps, compositionHold: () => { throw new Error('hold unreadable'); } }, policy);
  expect(f.rows).toEqual([f.original]);
  expect(f.resolves()).toBe(0);
  expect(f.takes).toEqual([]);
  expect(f.starts).toEqual([]);
  expect(f.events).toContainEqual(expect.objectContaining({ event: 'train.composition-hold-error', error: 'Error: hold unreadable' }));
  await serveQueue({ ...f.deps, compositionHold: () => null }, policy);
  expect(f.rows).toEqual([]);
  expect(f.takes).toEqual([[101]]);
  expect(f.starts).toEqual([[101]]);
});

test('hold read error after async resolve prevents dequeue and healthy retry boards', async () => {
  const f = fixture();
  let resolved = false;
  await serveQueue({ ...f.deps,
    async resolve(prs) { await Promise.resolve(); const result = await f.deps.resolve(prs); resolved = true; return result; },
    compositionHold: () => { if (resolved) throw new Error('hold unreadable after await'); return null; },
  }, policy);
  expect(resolved).toBe(true);
  expect(f.rows).toEqual([f.original]);
  expect(f.takes).toEqual([]);
  expect(f.starts).toEqual([]);
  await serveQueue({ ...f.deps, compositionHold: () => null }, policy);
  expect(f.rows).toEqual([]);
  expect(f.takes).toEqual([[101]]);
  expect(f.starts).toEqual([[101]]);
});
