// TRAIN-CAR-LEFT-FREES-FILES (0.4.12 P0 · 12-12 03:2x KST): a car with its outcome frees its files while its run goes on.
// Live: run mxj8crb2 diverted #45423 at 17:05 Z and isolated #45395 until 18:23 Z — 8 canvas PRs on #45423's files skipped
// «files overlap an in-flight train» every pick for 78 min (38 skips / h · lands 9 / h).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from './adapt.js';
import { emptyTrainResult, runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from './plan.js';
import { parseQueue, serveQueue, type QueueLine, type ServeDeps } from './queue.js';

const ROOT = resolve(import.meta.dir, '../../..');
const yaml = readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8');
const live = parseLandTrainPolicy(yaml);
const SIT = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));

const car = (pr: number, ...files: string[]): Car => ({ pr, head: pr.toString(16).padStart(40, 'a'), files, changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

/**
 * Train A = [#1 x.ts · #2 y.ts]: #1 is diverted at once, the run then keeps isolating #2 until A's gate opens.
 * #3 (x.ts) and #4 (x.ts) wait in the queue. #3's run holds x.ts until B's gate opens.
 */
async function scene(policy: LandTrainPolicy) {
  const cars = [car(1, 'src/x.ts'), car(2, 'src/y.ts'), car(3, 'src/x.ts'), car(4, 'src/x.ts')];
  let lines: QueueLine[] = parseQueue('1\n2\n3\n4');
  const events: Record<string, unknown>[] = [];
  const order: string[] = [];
  const running = new Set<string>();
  const A = gate(); const B = gate();
  let waits = 0;
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); }, requeue: () => {} },
    resolve: async (prs) => ({ cars: cars.filter(({ pr }) => prs.includes(pr)), skipped: [] }),
    ledger: (e) => { events.push(e); },
    runTrain: async (train, hooks) => {
      const name = train.map((c) => c.pr).join(',');
      order.push(`start ${name}${[...running].length ? ` while ${[...running].join(' ')}` : ''}`);
      running.add(name);
      const res = emptyTrainResult(); res.status = 'done';
      try {
        if (name === '1,2') {
          hooks?.onCarLeft?.(1); // #1 diverted (pretsc-red) — the run goes on with #2
          await A.p;
          res.landed.push({ pr: 2, head: train[1]!.head, train: 1 });
          return res;
        }
        if (name === '3') { A.open(); await B.p; } // A ends while #3 still holds x.ts — A's end must not free it
        res.landed.push(...train.map((c) => ({ pr: c.pr, head: c.head, train: 1 })));
        return res;
      } finally { running.delete(name); order.push(`end ${name}`); }
    },
    // nothing frees by itself → A ends after a while (the old run-end release) · B ends a while after A
    wait: async () => { waits++; if (waits === 40) A.open(); if (waits === 80) B.open(); await new Promise((r) => setTimeout(r, 1)); },
    stop: () => lines.length === 0 && running.size === 0,
  };
  await serveQueue(deps, policy);
  return { order, events };
}

test('a diverted car frees its files: #3 boards while the run that diverted #1 still isolates #2 · A ending does not free #3\'s file', async () => {
  expect(live.intake.releaseLeftCars).toBe(true);
  const { order, events } = await scene(live);
  expect(order).toEqual(['start 1,2', 'start 3 while 1,2', 'end 1,2', 'end 3', 'start 4', 'end 4']);
  expect(events.filter((e) => e.event === 'train.car-left')).toEqual([{ event: 'train.car-left', pr: 1, freed: 1, aboard: [2] }]);
});

test('release_left_cars false = the old run-end release (#3 waits for the whole run)', async () => {
  const off = parseLandTrainPolicy(yaml.replace('release_left_cars: true', 'release_left_cars: false'));
  expect(off.intake.releaseLeftCars).toBeUndefined();
  const { order, events } = await scene(off);
  expect(order.slice(0, 3)).toEqual(['start 1,2', 'end 1,2', 'start 3']);
  expect(events.some((e) => e.event === 'train.car-left')).toBe(false);
});

test('shared-only departure has no row; last car releases both files once', async () => {
  const cars = [car(1, 'src/x.ts'), { ...car(2, 'src/x.ts', 'src/y.ts'), stackParent: 1 }];
  let lines: QueueLine[] = parseQueue('1\n2|stack-parent:#1');
  const events: Record<string, unknown>[] = [];
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); }, requeue: () => {} },
    resolve: async (prs) => ({ cars: cars.filter(({ pr }) => prs.includes(pr)), skipped: [] }),
    ledger: (e) => { events.push(e); },
    runTrain: async (train, hooks) => {
      expect(train.map((c) => c.pr)).toEqual([1, 2]);
      hooks?.onCarLeft?.(1);
      expect(events.filter((e) => e.event === 'train.car-left')).toEqual([]);
      hooks?.onCarLeft?.(1); // duplicate outcome must not change aboard
      hooks?.onCarLeft?.(999); // unknown car must not change aboard
      hooks?.onCarLeft?.(2);
      hooks?.onCarLeft?.(2); // duplicate release must not produce another row
      const res = emptyTrainResult(); res.status = 'done';
      res.landed.push(...train.map((c) => ({ pr: c.pr, head: c.head, train: 1 })));
      return res;
    },
    wait: async () => { await new Promise((r) => setTimeout(r, 1)); },
    stop: () => lines.length === 0,
  };
  await serveQueue(deps, live);
  expect(events.filter((e) => e.event === 'train.car-left')).toEqual([{ event: 'train.car-left', pr: 2, freed: 2, aboard: [] }]);
});

test('the real train graph tells onCarLeft at each outcome, before the run ends (1 RED of 4 → the culprit · 3 land)', async () => {
  const marks: string[] = [];
  let main = 1;
  const ports: TrainPorts = {
    async main() { return main.toString(16).padStart(40, 'c'); },
    async build(_m, cars) { return { commit: 'b'.repeat(40), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars) {
      const bad = cars.some((c) => c.pr === 13);
      return bad ? { verdict: 'red', detail: 'TSC_ERR src/k/x13.ts', signature: 'tsc:13', failingFiles: ['src/k/x13.ts'] } : { verdict: 'green', detail: 'sim green', signature: '' };
    },
    async land(c) { marks.push(`land ${c.pr}`); main++; return { landed: true, detail: 'sim land' }; },
    now: () => 0,
    ledger: (e) => { if (e.event === 'train.done') marks.push('done'); },
    situations: () => SIT,
    history: () => [],
  };
  const root = mkdtempSync(join(tmpdir(), 'car-left-'));
  try {
    const res = await runLandTrain([11, 12, 13, 14].map((n) => car(n, `src/k/x${n}.ts`)), ports, live, { root, onCarLeft: (pr) => marks.push(`left ${pr}`) });
    expect([res.status, res.landed.map((l) => l.pr).sort(), res.culprits.map((c) => c.pr)]).toEqual(['done', [11, 12, 14], [13]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
  // each car left exactly once · a landed car right after its land · all before the run's done row
  for (const n of [11, 12, 13, 14]) expect(marks.filter((m) => m === `left ${n}`)).toHaveLength(1);
  for (const n of [11, 12, 14]) expect(marks.indexOf(`left ${n}`)).toBe(marks.indexOf(`land ${n}`) + 1);
  expect(Math.max(...[11, 12, 13, 14].map((n) => marks.indexOf(`left ${n}`)))).toBeLessThan(marks.indexOf('done'));
});
