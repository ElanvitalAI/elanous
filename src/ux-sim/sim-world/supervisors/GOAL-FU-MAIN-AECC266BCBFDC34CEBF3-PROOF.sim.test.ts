import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('landing audit proof runs the recorded main and repaired paths through the world registry', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'landing-audit-proof-run-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'graph',
      only: 'GOAL-FU-MAIN-AECC266BCBFDC34CEBF3-PROOF', runDir,
      packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine })))
      .toEqual([{ verdict: 'pass', diff: null }]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);
