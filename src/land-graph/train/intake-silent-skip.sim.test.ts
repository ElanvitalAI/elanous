import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, recordReviewResult,
} from '../../kit/stage-ledger/review.js';
import { emptyTrainResult } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { parseQueue, pickTrain, serveQueue, type QueueLine, type ServeDeps } from './queue.js';
import { reviewSettledOn } from './review-dispatch.js';

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));

function car(pr: number, file: string): Car {
  return { pr, head: pr.toString(16).padStart(40, 'a'), files: [file], changedLines: 1,
    priorRefusals: 0, receipt: 'GREEN', reviewCleared: true };
}

function scene(cars: Car[], queue: string) {
  let lines = parseQueue(queue);
  const requeued: QueueLine[] = [];
  const events: Record<string, unknown>[] = [];
  const store = memoryReviewLedgerStore();
  const io = { store, policy: loadReviewStagePolicy().policy! };
  const reviewSettled = (pr: number, head: string) => reviewSettledOn(projectReviewLedger(store.rows), pr, head);
  const deps: ServeDeps = {
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); },
      requeue: (back) => { requeued.push(...back); lines = [...back, ...lines]; },
    },
    resolve: async (prs) => ({ cars: cars.filter(({ pr }) => prs.includes(pr)), skipped: [] }),
    reviewSettled,
    ledger: (event) => { events.push(event); },
    runTrain: async () => { throw new Error('unexpected train run'); },
    wait: async () => {},
  };
  function settle(c: Car, verdict: 'WARN' | 'FAIL' = 'WARN') {
    expect(recordReviewResult(io, { pr: c.pr, head: c.head, actor: 'SELF-REVIEW', via: 'self-review',
      reviewer: 'terra', reviewed: true, verdict, must: verdict === 'FAIL' ? ['unresolved finding'] : [], securityFindings: [] }, new Date('2026-12-07T00:00:00Z')).ok).toBe(true);
  }
  return { deps, events, requeued, reviewSettled, settle };
}

test('#43711 unsettled p0 hub boards alone ahead of settled normal cars', async () => {
  const hub = car(43711, 'package.json');
  const normals = [43712, 43713].map(pr => car(pr, `src/car-${pr}.ts`));
  const s = scene([...normals, hub], '43712\n43713\n43711|p0 operator');
  s.settle(hub, 'FAIL');
  for (const normal of normals) s.settle(normal);
  expect(s.reviewSettled(hub.pr, hub.head)).toBe(false);
  expect(await pickTrain(s.deps, policy, new Set(), new Set())).toEqual([hub]);
  expect(s.events).toEqual([{ event: 'train.intake-skip', skipped: normals.map(({ pr }) =>
    expect.objectContaining({ pr, reason: 'class' })) }, { event: 'train.take', prs: [hub.pr] }]);
});

test('settled reorder within p0 logs an omitted car with no review row', async () => {
  const missing = car(43711, 'package.json');
  const settled = car(43712, 'src/normal.ts');
  const s = scene([missing, settled], '43711|p0 first\n43712|p0 second');
  s.settle(settled);
  expect(s.reviewSettled(missing.pr, missing.head)).toBe(false);
  expect(await pickTrain(s.deps, policy, new Set(), new Set())).toEqual([settled]);
  expect(s.events).toEqual([{ event: 'train.intake-skip', skipped: [
    expect.objectContaining({ pr: missing.pr, reason: 'class', pushedBack: true }),
  ] }, { event: 'train.take', prs: [settled.pr] }]);
});

test('busy files, stack-parent wait and resolver skips share one row per pick', async () => {
  const parent = car(43180, 'src/shared.ts');
  const child = car(43181, 'src/child.ts');
  const s = scene([parent, child], '43180\n43181|stack-parent:#43180\n43182');
  const closed = { pr: 43182, why: 'state CLOSED' };
  s.deps.resolve = async (prs) => ({ cars: [parent, child], skipped: prs.includes(closed.pr) ? [closed] : [] });
  const deferred = [
    expect.objectContaining({ pr: parent.pr, reason: 'busy-files' }),
    expect.objectContaining({ pr: child.pr, reason: 'stack-wait', with: [parent.pr] }),
  ];
  for (const skipped of [[...deferred, closed], deferred]) {
    expect(await pickTrain(s.deps, policy, new Set(parent.files), new Set())).toEqual([]);
    expect(s.events.at(-1)).toEqual({ event: 'train.intake-skip', skipped });
  }
  expect(s.events).toHaveLength(2);
});

test('park preserves p0 and stack-parent marks and unpark reuses the queued line', async () => {
  const child = car(43711, 'package.json');
  const s = scene([child], '43711|p0 stack-parent:#43710');
  let now = 0;
  let runs = 0;
  const result = { ...emptyTrainResult(), status: 'done' };
  s.deps.landed = () => true;
  s.deps.now = () => now;
  s.deps.wait = async (ms) => { now += ms; };
  s.deps.stop = () => runs === 2;
  s.deps.runTrain = async () => ++runs === 1 ? {
    ...result, sentBack: [{ pr: child.pr, why: 'hold', park: { head: child.head, backoff: true } }],
  } : result;
  await serveQueue(s.deps, policy);
  expect(s.requeued).toEqual([{ pr: child.pr, note: 'p0 stack-parent:#43710 · parked: hold' }]);
  expect(s.events).toContainEqual(expect.objectContaining({ event: 'train.unpark', pr: 43711, why: 'backoff' }));
  expect(runs).toBe(2);
});


test('a missing resolver result is identified without conflating it with a busy claim', async () => {
  const s = scene([], '43182');
  expect(await pickTrain(s.deps, policy, new Set(), new Set())).toEqual([]);
  expect(s.events).toEqual([{ event: 'train.intake-skip', skipped: [
    { pr: 43182, kind: 'defer', reason: 'resolution-missing', why: 'queue resolution did not return a result' },
  ] }]);
});

test('settling verdict-refused rows preserves concurrent pushes without silently skipping or blocking healthy cars', async () => {
  const pushed = car(43180, 'src/pushed.ts');
  const unchanged = car(43181, 'src/unchanged.ts');
  const healthy = car(43182, 'src/healthy.ts');
  let lines = parseQueue(`43180|p1 head=${pushed.head}\n43181|p1 head=${unchanged.head}\n43182|p1`);
  const nextHead = 'b'.repeat(40);
  const s = scene([pushed, unchanged, healthy], '');
  s.deps.queue = {
    read: () => lines,
    take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); },
    requeue: (back) => { lines = [...back, ...lines]; },
  };
  s.deps.boardingVerdicts = () => (pr, id) => (pr === 43180 && id.head === pushed.head)
    ? 'culprit'
    : (pr === 43181 && id.head === unchanged.head) ? 'dropped' : undefined;
  s.deps.resolve = async () => {
    lines = lines.map(line => line.pr === 43180 ? { pr: 43180, note: `p1 head=${nextHead}` } : line);
    return { cars: [pushed, unchanged, healthy], skipped: [] };
  };
  expect(await pickTrain(s.deps, policy, new Set(), new Set())).toEqual([healthy]);
  expect(lines).toEqual([{ pr: 43180, note: `p1 head=${nextHead}` }]);
  expect(s.events).toEqual([
    {
      event: 'train.intake-skip',
      skipped: [
        { pr: 43180, why: `culprit @${pushed.head}` },
        { pr: 43181, why: `dropped @${unchanged.head}` },
      ],
    },
    { event: 'train.take', prs: [43182] },
  ]);
});

test('settling resolver-refused rows preserves concurrent pushes while dropping unchanged skips', async () => {
  const nextHead = 'c'.repeat(40);
  let lines = parseQueue('43180|p1 head=aaaaaaaaaaaa\n43181|p1 head=bbbbbbbbbbbb');
  const s = scene([], '');
  s.deps.queue = {
    read: () => lines,
    take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); },
    requeue: (back) => { lines = [...back, ...lines]; },
  };
  s.deps.resolve = async () => {
    lines = [...lines, { pr: 43180, note: `p1 head=${nextHead}` }];
    return {
      cars: [],
      skipped: [
        { pr: 43180, why: 'no same-head GREEN receipt' },
        { pr: 43181, why: 'state CLOSED' },
      ],
    };
  };
  expect(await pickTrain(s.deps, policy, new Set(), new Set())).toEqual([]);
  expect(lines).toEqual([
    { pr: 43180, note: 'p1 head=aaaaaaaaaaaa' },
    { pr: 43180, note: `p1 head=${nextHead}` },
  ]);
  expect(s.events).toEqual([{
    event: 'train.intake-skip',
    skipped: [
      { pr: 43180, why: 'no same-head GREEN receipt' },
      { pr: 43181, why: 'state CLOSED' },
    ],
  }]);
});
