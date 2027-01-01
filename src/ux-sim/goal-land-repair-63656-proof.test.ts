import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('supervisors proof runs shard provenance in both engines', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-63656-PROOF.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id: 'GOAL-LAND-REPAIR-63656-PROOF', module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-63656-PROOF.ts' }] });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-63656-PROOF.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-LAND-REPAIR-63656-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63656-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-63656-PROOF', stateRoot: root, runId: 'land-repair-63656', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([['legacy', 'pass', null, null], ['graph', 'pass', null, null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
