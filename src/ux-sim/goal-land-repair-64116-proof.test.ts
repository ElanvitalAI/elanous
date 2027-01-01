import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-64116-proof.js';

test('debate closure repair runs through the supervisors world on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-LAND-REPAIR-64116-PROOF']);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-land-repair-64116-proof.yaml', 'utf8'))).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id: 'GOAL-LAND-REPAIR-64116-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-land-repair-64116-proof.ts' }] });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-land-repair-64116-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-LAND-REPAIR-64116-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64116-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-64116-PROOF', stateRoot: root, runId: 'land-repair-64116', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([['legacy', 'pass', null, null], ['graph', 'pass', null, null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
