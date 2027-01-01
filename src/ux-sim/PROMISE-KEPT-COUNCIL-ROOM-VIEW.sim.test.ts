import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/desktop/PROMISE-KEPT-COUNCIL-ROOM-VIEW.js';

const id = 'PROMISE-KEPT-COUNCIL-ROOM-VIEW';

test('promise-named council room scene is green for seeds 1..3', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'promise-council-room-view-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'desktop', seed, engine: 'legacy', only: id, stateRoot: join(root, String(seed)), runId: `promise-council-room-view-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.actual, row.verdict])).toEqual([['pass', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
