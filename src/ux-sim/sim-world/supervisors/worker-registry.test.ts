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

async function expectGreenScenes(ids: readonly string[]): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'worker-registry-scene-'));
  try {
    for (const id of ids) for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', only: id, seed, engine: 'both', packRoot,
        expectFile: join(packRoot, 'expect/supervisors.json'), expectBaseFile: null, runDir: join(root, `${id}-${seed}`) });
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
