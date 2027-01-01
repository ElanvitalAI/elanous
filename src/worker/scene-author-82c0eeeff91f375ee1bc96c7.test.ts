import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';
import { loadRepairTargetPolicy } from './capsule-repair-target.js';
import { workerFleetPolicyPath } from './fleet-policy.js';

const only = 'GOAL-PRE-PUSH-CLEAN-HEAD-PROOF';
test(only + ' guards unchanged and changed heads on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'push-tsc-'));
  const packRoot = join(import.meta.dir, '../ux-sim/worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    for (const row of rows) if (row.actual !== 'pass') console.error(row);
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, loadRepairTargetPolicy(workerFleetPolicyPath()).focusedTestMs);
