import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('commit builds and retained previews work together in the supervisors scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-65612-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-65612-PROOF',
      stateRoot: root, runId: 'land-65612', seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(({ verdict, diffFirstLine }) => [verdict, diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-45237-PROOF.sim.test.ts
}, 120_000);
