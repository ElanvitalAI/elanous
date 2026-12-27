import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF.js';

test('goal floor summary type recovery is registered and its removed repair reproduces TS2322', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF']);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF.yaml', 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id: 'GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF', module: 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'goal-floor-types-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF', stateRoot: root, runId: 'goal-floor-types', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null, null], ['graph', 'pass', null, null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
