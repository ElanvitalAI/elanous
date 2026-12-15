import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test.each(['SUPPLY-REFILL-HEAD-OF-LINE', 'GOAL-LAND-REPAIR-45936-PROOF'])('%s', async (scenario) => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'supply-refill-head-of-line-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'graph', only: scenario,
      expectBaseFile: null, runId: 'supply-refill-head-of-line-test', stateRoot,
      packRoot: resolve(import.meta.dir, '../../ux-sim/worlds'), isolate: 'inline',
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
