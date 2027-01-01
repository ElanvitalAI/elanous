import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-60438-PROOF';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-60438-PROOF.json';

test('GOAL-LAND-REPAIR-60438-PROOF is registered and green in both engines', async () => {
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-60438-PROOF.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-60438-PROOF.ts' }] });
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as { entries: Record<string, { expect?: string }> };
  expect(table.entries[`supervisors/${id}`]?.expect).toBe('green');

  const root = mkdtempSync(join(tmpdir(), 'land-repair-60438-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      stateRoot: root, runId: 'land-repair-60438', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
