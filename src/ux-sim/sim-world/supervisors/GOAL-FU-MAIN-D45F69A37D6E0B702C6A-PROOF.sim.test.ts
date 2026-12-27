import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const scene = 'GOAL-FU-MAIN-D45F69A37D6E0B702C6A-PROOF';

test('recovery proof scene passes on both engines', async () => {
  const stateRoot = mkdtempSync(join('/tmp', 'fu-main-d45f69-proof-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: scene,
      expectBaseFile: null,
      runId: `${scene}-seed-1`,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.expected, row.actual, row.verdict])).toEqual([
      [scene, 'legacy', 'green', 'pass', 'pass'],
      [scene, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
