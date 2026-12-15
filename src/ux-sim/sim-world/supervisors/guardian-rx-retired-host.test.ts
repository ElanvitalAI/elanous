import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-46047-PROOF', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'retired-host-proof-'));
  try {
    const run = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-46047-PROOF',
      engine: 'graph', seed: 1, runId: 'retired-host-proof', stateRoot, isolate: 'inline', expectBaseFile: null,
    });
    expect(run.scenarios).toHaveLength(1);
    expect(run.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass', diffFirstLine: null });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 90_000);
