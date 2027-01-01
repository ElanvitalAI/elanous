import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { replayUpgrade, simWorldScenarios } from './GOAL-TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF-PROOF.js';
import { runSimWorlds } from '../kernel.js';

test('serve excludes same-head culprits and drops across handoff and crash, then boards a push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reboard-'));
  try { await replayUpgrade(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('preserves a same-PR push appended during resolution after the locked raw-row comparison', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-raw-row-'));
  try {
    const file = join(root, 'raw-row.queue');
    writeFileSync(file, '101|old\n102|closed\n103|unrelated\n');
    const queue = fileQueueStore(file);
    const snapshots: string[] = [];
    const actualTransact = queue.transact;
    queue.transact = (update, options) => actualTransact(before => {
      snapshots.push(before);
      return update(before);
    }, options);
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    let entered!: () => void;
    let resume!: () => void;
    const resolving = new Promise<void>(resolve => { entered = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    const deps: ServeDeps = {
      queue,
      async resolve() {
        entered();
        await release;
        return { cars: [], skipped: [{ pr: 101, why: 'state CLOSED' }, { pr: 102, why: 'state CLOSED' }] };
      },
      ledger() {},
      runTrain: async () => emptyTrainResult(),
      wait: async () => {},
    };
    const picking = pickTrain(deps, policy, new Set(), new Set([103]));
    await resolving;
    expect(queue.transact(before => `${before}101|new push\n`)).toBe(true);
    resume();
    expect(await picking).toEqual([]);
    expect(snapshots).toEqual([
      '101|old\n102|closed\n103|unrelated\n',
      '101|old\n102|closed\n103|unrelated\n101|new push\n',
    ]);
    expect(readFileSync(file, 'utf8')).toBe('103|unrelated\n101|new push\n');
  }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('raw-row reboard scene is registered and passes both engines across three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-raw-row-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ stateRoot: join(root, String(seed)), runId: `raw-row-${seed}`, worldId: 'supervisors', only: 'GRAPH-RUNNER-TRAIN-RAW-ROW-REBOARD', seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

// A filesystem failure at the real ledger boundary occurs before A can retire.
test('scenario reports an early A failure instead of waiting for retirement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reboard-failure-'));
  mkdirSync(join(root, 'train.jsonl'));
  const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      simWorldScenarios[0]!.run(ctx),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('scenario stuck waiting for retirement')), 500); }),
    ]);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.diff).toContain('EISDIR');
  } finally {
    if (timer) clearTimeout(timer);
    rmSync(root, { recursive: true, force: true });
  }
});
