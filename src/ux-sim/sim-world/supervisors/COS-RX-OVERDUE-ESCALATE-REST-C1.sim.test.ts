import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const SCENE = 'COS-RX-OVERDUE-ESCALATE-REST-C1';

test('supervisors/COS-RX-OVERDUE-ESCALATE-REST-C1 passes on both engines across repeated seeds', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === SCENE)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'cos-rx-overdue-escalate-rest-c1-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: SCENE,
        expectBaseFile: null,
        runId: `${SCENE}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.engine, row.expected, row.actual, row.verdict])).toEqual([
        [SCENE, 'legacy', 'green', 'pass', 'pass'],
        [SCENE, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
