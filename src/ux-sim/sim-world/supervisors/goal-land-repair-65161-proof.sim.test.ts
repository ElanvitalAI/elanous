import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-65161-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('landing proof is registered and runs both real hook paths', async () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/supervisors/goal-land-repair-65161-proof.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-65161-proof.json', 'utf8'));
  expect(pack).toContain('id: GOAL-LAND-REPAIR-65161-PROOF');
  expect(pack).toContain('module: src/ux-sim/sim-world/supervisors/goal-land-repair-65161-proof.ts');
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-65161-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-65161-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
