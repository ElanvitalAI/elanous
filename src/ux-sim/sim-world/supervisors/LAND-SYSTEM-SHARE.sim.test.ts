import { SHARE_KEY } from '../../../land-graph/train/system-share.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { registerLandTrainCommand, serveLandTrain } from '../../../cli/land-train-cli.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { livePaths, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Command } from 'commander';
import { join } from 'node:path';
import { simWorldScenarios } from './LAND-SYSTEM-SHARE.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-share-'));
  try {
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('eln land train share prints the ledger value and the shipped default is 0', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-share-cli-'));
  try {
    const read = async () => {
      const out: string[] = [], land = new Command('land');
      registerLandTrainCommand(land, { paths: () => ({ stateRoot: root }) as never, print: l => { out.push(l); } });
      await land.parseAsync(['train', 'share'], { from: 'user' });
      return out;
    };
    expect(await read()).toEqual(['0']);
    const set = await setOpsValue({ key: SHARE_KEY, value: '10', by: 'OP', why: 'step 2' } as never, { stateRoot: root } as never);
    expect(set).toMatchObject({ ok: true });
    expect(await read()).toEqual(['10']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('LAND-DESK-COLLECT: serve collects land-train finished checks, so the desk can remove them later', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-desk-collect-'));
  try {
    const env = { ...process.env, LAND_TRAIN_REPO: root, LAND_TRAIN_QUEUE: join(root, 'lane.queue'), ELANOUS_PREGATE_GREEN_DIR: join(root, 'green') };
    const paths = { ...livePaths(env), seatState: root, stateRoot: root, ledgerFile: join(root, 'train.jsonl') };
    const desk = liveDeskStore(root), at = '2026-12-22T00:00:00.000Z';
    for (const [key, status] of [['cheap-check-finished', 'done'], ['cheap-check-waiting', 'queued']] as const) {
      desk.write({ schema: 1, key, kind: 'cheap-check', by: 'land-train', params: { pr: '9' }, status, attempt: 2, submittedAt: at, queuedAt: at, updatedAt: at } as never);
    }
    const rows: Record<string, unknown>[] = [];
    await serveLandTrain(parseLandTrainPolicy(loadLandTrainPolicyFile()), paths, {
      queue: fileQueueStore(join(root, 'lane.queue')), ledger: e => { rows.push(e); }, stop: () => true,
      resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('no train in this scene'); },
    }, { wait: async () => {} }, undefined, env);
    expect(desk.collected('land-train')).toEqual({ 'cheap-check-finished': 2 });
    expect(rows.filter(r => r.event === 'train.desk-collect-error')).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
