import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GREEN-SHARD-CARRY-DROPS-AFTER-RED';
describe(id, () => {
  test('registered and passes both engines for five seeds', async () => {
    expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.filter(s => s.id === id)).toHaveLength(1);
    const root = mkdtempSync(join(tmpdir(), 'shard-carry-sim-'));
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed, stateRoot: root, runId: `carry-${seed}`, expectBaseFile: null, isolate: 'inline' });
        expect(result.ok).toBe(true);
        expect(result.scenarios.map(s => s.actual)).toEqual(['pass', 'pass']);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
