import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('recovery proof is registered and exercises test, pinned retry, and harvest', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', only: 'GOAL-FU-MAIN-50420B7153A2D558533C-PROOF', engine: 'graph', seed: 7, runDir, packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ scenario: 'GOAL-FU-MAIN-50420B7153A2D558533C-PROOF', actual: 'pass', verdict: 'pass' });
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
