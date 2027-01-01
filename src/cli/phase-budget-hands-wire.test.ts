import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercisePhaseBudget } from '../ux-sim/sim-world/supervisors/PHASE-BUDGET-HANDS-WIRE.js';

test('phase set signs the effective hand budget, expires to YAML and rejects missing keys', () => {
  const root = mkdtempSync(join(tmpdir(), 'phase-budget-'));
  try {
    const run = exercisePhaseBudget(root);
    expect(run.status, run.stderr).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
