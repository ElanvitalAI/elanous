import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('supervisors protects program starters and retains the screen repair rules', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-66508-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../ux-sim/worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-66508-PROOF',
      expectBaseFile: null, runId: 'land-repair-66508', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.scenario, s.expected, s.actual, s.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-66508-PROOF', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
