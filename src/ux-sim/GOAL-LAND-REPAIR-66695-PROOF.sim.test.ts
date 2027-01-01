import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-66695-proof.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

test('land repair proof runs the repaired land-hold path and its registered pack', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-land-repair-66695-proof.yaml', 'utf8'));
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-66695-proof.json', 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(pack).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id: 'GOAL-LAND-REPAIR-66695-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-land-repair-66695-proof.ts' }],
  });
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-66695-PROOF']?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-66695-'));
  try {
    const ctx = { universeRoot: root, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: #66695
}, 120000);
