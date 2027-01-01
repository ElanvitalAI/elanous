import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake, greenOutsideQueue } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './green-intake-orphan-sweep.js';

test('old same-head GREEN orphans enter the queue and status counts them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-orphan-'));
  try {
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const windowMs = policy.train.receiptMaxAgeMin * 60_000;
    const now = Date.now();
    const at = now - windowMs - 1000;
    const dir = join(root, 'green');
    const queue = fileQueueStore(join(root, 'queue'));
    const head = 'a'.repeat(40);
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const facts = async () => new Map([[1, pr], [2, pr], [3, pr]]);
    for (const n of [1, 2, 3]) {
      const path = join(dir, `${n}-${head.slice(0, 12)}-fixture`);
      writePregateReceipt(path, { pr: n, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(path, 'receipt.json'), at / 1000, at / 1000);
    }
    expect(await greenOutsideQueue({ dir, queue, facts }, now - windowMs)).toBe(3);
    await createGreenIntake({ dir, queue, facts, readCurrent: () => pr, now: () => now, ledger: () => {}, ledgerFile: join(root, 'ledger') },
      { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs }).sweep();
    expect(queue.snapshot().trim().split('\n').length).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scene exercises the actual CLI and five cars over three seeds', async () => {
  const scenario = simWorldScenarios[0]!;
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), 'green-scene-'));
    try {
      const recorder = createSimWorldRecorder({ dir: join(root, 'rec'), world: 'land', scenario: scenario.id, seed, engine: 'graph' });
      const result = await scenario.run({ world: 'land', scenarioId: scenario.id, seed, engine: 'graph', universeRoot: root,
        recorder, random: () => 0.5, device: () => { throw new Error('no devices'); }, readProduct: () => { throw new Error('Unexpected product read'); } });
      expect(result).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 120_000);

test('GREEN-ORPHAN-LOOKBACK r3: status counts every orphan in the lookback (not the sweep budget) · a lookback shorter than the window keeps in-window GREENs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-orphan-status-'));
  try {
    const windowMs = 90 * 60_000;
    const now = Date.now();
    const dir = join(root, 'green');
    const queue = fileQueueStore(join(root, 'queue'));
    const head = 'c'.repeat(40);
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const draft = { head, state: 'OPEN', draft: true, roundCap: false };
    const put = (n: number, at: number) => {
      const path = join(dir, `${n}-${head.slice(0, 12)}-fixture`);
      writePregateReceipt(path, { pr: n, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(path, 'receipt.json'), at / 1000, at / 1000);
    };
    for (let n = 1; n <= 12; n++) put(n, now - windowMs - n * 60_000); // 12 orphans (> green_orphan_per_sweep 8)
    put(100, now - 10 * 60_000); // one in-window GREEN
    put(101, now - 10 * 60_000); // an in-window draft is not an orphan
    const facts = async (prs: readonly number[]) => new Map(prs.map(n => [n, n === 101 ? draft : pr]));
    expect(await greenOutsideQueue({ dir, queue, facts }, now - windowMs, now - 3 * 3_600_000)).toBe(13);
    // inverted config: lookback 5 min < window 90 min → the in-window GREEN still counts (clamped to the window)
    expect(await greenOutsideQueue({ dir, queue, facts }, now - windowMs, now - 5 * 60_000)).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
