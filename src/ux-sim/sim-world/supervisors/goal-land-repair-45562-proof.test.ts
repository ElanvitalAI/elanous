import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-45562-PROOF runs the OP organ federation entrypoint in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-op-organ-land-repair-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-45562-PROOF', engine: 'both',
      seed: 1, runId: 'land-repair-45562', stateRoot, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['GOAL-LAND-REPAIR-45562-PROOF', 'legacy', 'pass', null],
      ['GOAL-LAND-REPAIR-45562-PROOF', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
