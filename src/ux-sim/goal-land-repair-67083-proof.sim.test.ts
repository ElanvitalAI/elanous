import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-67083-proof.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

test('phone edits and the document tab bar work together', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-land-repair-67083-proof.yaml', 'utf8'));
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-67083-proof.json', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id: 'GOAL-LAND-REPAIR-67083-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-land-repair-67083-proof.ts', packages: ['apps/pwa'] }] });
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-67083-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-67083-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: #67083
}, 120000);
