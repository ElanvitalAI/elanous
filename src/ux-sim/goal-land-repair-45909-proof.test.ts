import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-45909-PROOF';
const packPath = 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-45909-PROOF.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-45909-PROOF.json';

test('45909 proof runs the repaired sim door through both engines', async () => {
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-45909-PROOF.ts' }],
  });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-repair-45909-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-45909', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
