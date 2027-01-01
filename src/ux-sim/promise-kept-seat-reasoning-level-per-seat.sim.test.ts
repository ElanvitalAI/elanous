import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/PROMISE-KEPT-SEAT-REASONING-LEVEL-PER-SEAT.js';

const id = 'PROMISE-KEPT-SEAT-REASONING-LEVEL-PER-SEAT';

test('promise scene is green for seeds 1..3 on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'promise-seat-reasoning-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: id, stateRoot: join(root, String(seed)), runId: `promise-seat-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
