import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered conflict repair scene runs through the supervisors entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conflict-repair-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-73421AE7561DD2D1C2FD-REST-OPEN',
      engine: 'graph', seed: 1, stateRoot: root, runId: 'conflict-repair-scene',
      expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['FU-MAIN-73421AE7561DD2D1C2FD-REST-OPEN', 'green', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/supervisors/sim-supervisors-shard.test.ts
}, 60000);
