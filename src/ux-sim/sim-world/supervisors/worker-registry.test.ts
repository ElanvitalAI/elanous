import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const restartScene = 'SUP-WORKER-STALL-RESTART';
// Match the loaded-host allowance for 20 in-process runs in bus-public-contract.test.ts.
const sceneTimeoutMs = 30_000;
const ids = ['SUP-WORKER-STALL-RESTART', 'SUP-WORKER-ORPHAN-STOP', 'SUP-WORKER-APPROVAL-CARD', 'SUPERVISE-VIA-WORKER-REGISTRY-1'];
const registrationScene = 'SUPERVISE-VIA-WORKER-REGISTRY-3';
const recoveredScene = 'SUP-WORKER-STALL-RECOVERED';
const shardExpect = (id: string): string => join(packRoot, `expect/supervisors/${id}.json`);

async function expectGreenScenes(ids: readonly string[], expectFile = join(packRoot, 'expect/supervisors.json')): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'worker-registry-scene-'));
  try {
    for (const id of ids) for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', only: id, seed, engine: 'both', packRoot,
        expectFile, expectBaseFile: null, runDir: join(root, `${id}-${seed}`) });
      expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort()).toEqual(['graph:pass:pass', 'legacy:pass:pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('run-doctor S-E: shipped policy sends exactly one seat-control migrate for one stalled census worker', async () => {
  await expectGreenScenes([restartScene]);
}, sceneTimeoutMs);

test('registry orphan, approval, and shared supervision scenes execute shipped YAML on both engines for seeds 1-5', async () => {
  await expectGreenScenes(ids);
}, sceneTimeoutMs);

test('registration and policy: worker-watch acts through v3 rights and resolves after_min from agent.yaml', async () => {
  await expectGreenScenes([registrationScene], shardExpect(registrationScene));
}, sceneTimeoutMs);

test('run-doctor recheck: a stalled worker that recovers before the act gets no restart call', async () => {
  await expectGreenScenes([recoveredScene], shardExpect(recoveredScene));
}, sceneTimeoutMs);

test('integrated registry persists exactly one orphan stop and excludes the exited child on restart', async () => {
  const id = 'GOAL-SUPERVISE-VIA-WORKER-REGISTRY-7-PROOF';
  await expectGreenScenes([id], shardExpect(id));
}, sceneTimeoutMs);
