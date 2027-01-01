import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildOnPool, livePaths, livePorts, openPrRefreshClock, resolveCars } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { pickTrain, serveQueue, trainAsidesPath } from './queue.js';

test('open PR refresh clock keeps cadence without overlapping slow refreshes', async () => {
  let time = 0, calls = 0;
  let finish!: () => void;
  const clock = openPrRefreshClock(() => { calls++; return new Promise<void>(resolve => { finish = resolve; }); }, 60_000, () => time);
  clock(); clock();
  await Promise.resolve();
  expect(calls).toBe(1);
  time = 60_000;
  clock();
  expect(calls).toBe(1);
  finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  clock();
  await Promise.resolve();
  expect(calls).toBe(2);
  finish();
});

test('resolve reads the shared snapshot without invoking the legacy refresher', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-shared-snapshot-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    let calls = 0;
    const result = await resolveCars([], paths, undefined, (_prs) => { calls++; });
    expect(result).toEqual({ cars: [], skipped: [] });
    expect(calls).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('inspection pick places required PR first and product code before test-only work', async () => {
  const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
  const rows = [{ pr: 2, note: 'test' }, { pr: 3, note: 'product' }, { pr: 1, note: 'release' }];
  let chosen: number[] = [];
  const deps = {
    queue: { read: () => rows, take: () => {}, requeue: () => {} },
    resolve: async (prs: readonly number[]) => ({ cars: prs.map(pr => ({ pr, head: String(pr).repeat(40), files: [pr === 2 ? 'src/a.test.ts' : `src/a${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
    mustLandList: () => [1],
    runTrain: async () => { throw new Error('not run'); }, ledger: () => {}, wait: async () => {},
  };
  await pickTrain(deps, policy, new Set(), new Set(), undefined, undefined, undefined, false, new Map(), cars => { chosen = cars.map(c => c.pr); return cars; });
  expect(chosen).toEqual([1, 3, 2]);
});

test('product-first keeps the first composition car anchored', async () => {
  const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
  const rows = [{ pr: 1, note: 'scene' }, { pr: 2, note: 'product' }, { pr: 3, note: 'test' }];
  let chosen: number[] = [];
  const deps = {
    queue: { read: () => rows, take: () => {}, requeue: () => {} },
    resolve: async (prs: readonly number[]) => ({
      cars: prs.map(pr => ({
        pr, head: String(pr).repeat(40),
        files: [pr === 1 ? 'src/ux-sim/sim-world/scene.sim.test.ts' : pr === 2 ? 'src/product.ts' : 'src/a.test.ts'],
        changedLines: 1, priorRefusals: 0, receipt: 'green',
      })), skipped: [],
    }),
    mustLandList: () => [],
    runTrain: async () => { throw new Error('not run'); }, ledger: () => {}, wait: async () => {},
  };
  await pickTrain(deps, policy, new Set(), new Set(), undefined, undefined, undefined, false, new Map(), cars => {
    chosen = cars.map(car => car.pr);
    return cars;
  });
  expect(chosen).toEqual([1, 2, 3]);
});

test('the serve graph writes its real aside snapshot through the live port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-asides-'));
  try {
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    const ports = livePorts(policy, paths, () => {});
    await serveQueue({
      queue: { read: () => [], take: () => {}, requeue: () => {} },
      resolve: async () => ({ cars: [], skipped: [] }),
      runTrain: async () => { throw new Error('empty queue must not run a train'); },
      ledger: () => {}, wait: async () => {}, stop: () => true,
      now: () => 0, asides: ports.asides,
    }, policy);
    expect(JSON.parse(readFileSync(trainAsidesPath(root), 'utf8'))).toEqual({ at: '1970-01-01T00:00:00.000Z', called: null, waiting: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('desktop build tries the next server in the pool within the same round when a server gives no answer', async () => {
  const asked: string[] = [];
  const verdict = await buildOnPool(['srv-3', 'srv-2', 'srv-1'], async host => {
    asked.push(host);
    if (host === 'srv-3') return { out: '' };
    if (host === 'srv-2') return { out: 'DESKTOP_BUILD rc=0\n' };
    return { out: 'DESKTOP_BUILD rc=1\n' };
  });
  expect(asked).toEqual(['srv-3', 'srv-2']);
  expect(verdict).toEqual({ rc: 0, out: 'DESKTOP_BUILD rc=0\n' });
});
