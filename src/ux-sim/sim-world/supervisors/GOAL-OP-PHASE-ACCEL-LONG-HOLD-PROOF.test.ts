import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('OP-PHASE-ACCEL-LONG-HOLD · C1 C2 E1–E3 U1', async () => {
  const only = 'GOAL-OP-PHASE-ACCEL-LONG-HOLD-PROOF';
  const runDir = mkdtempSync(join(tmpdir(), 'phase-hold-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, engine: 'graph', seed: 1, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: only, verdict: 'pass' })]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
