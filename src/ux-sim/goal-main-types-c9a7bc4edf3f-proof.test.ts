import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-main-types-c9a7bc4edf3f-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

test('recovery type proof is registered and passes on both simulation engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-MAIN-TYPES-C9A7BC4EDF3F-PROOF']);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-main-types-c9a7bc4edf3f-proof.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id: 'GOAL-MAIN-TYPES-C9A7BC4EDF3F-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-main-types-c9a7bc4edf3f-proof.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-main-types-c9a7bc4edf3f-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-MAIN-TYPES-C9A7BC4EDF3F-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'main-types-c9a-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-MAIN-TYPES-C9A7BC4EDF3F-PROOF', stateRoot: root, runId: 'main-types-c9a-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
