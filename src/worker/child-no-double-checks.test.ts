import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleOuterChecksOnly } from './fleet-child-harness.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/child-no-double-checks.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('only an explicit boolean true enables the outer-only policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'outer-checks-'));
  const path = join(dir, 'policy.yaml');
  try {
    expect(capsuleOuterChecksOnly(path)).toBe(false);
    for (const value of ['false', 'null', '"true"', '[', '']) {
      writeFileSync(path, `drivers:\n  child-harness:\n    capsule_outer_checks_only: ${value}\n`);
      expect(capsuleOuterChecksOnly(path)).toBe(false);
    }
    writeFileSync(path, 'drivers:\n  child-harness:\n    capsule_outer_checks_only: true\n');
    expect(capsuleOuterChecksOnly(path)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('capsule graph and post-graph checks follow the policy', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'outer-checks-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
