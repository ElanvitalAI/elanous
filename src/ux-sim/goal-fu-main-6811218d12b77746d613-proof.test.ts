import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-fu-main-6811218d12b77746d613-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

test('train gates recovery proof is registered and runs on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-FU-MAIN-6811218D12B77746D613-PROOF']);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-fu-main-6811218d12b77746d613-proof.yaml', 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id: 'GOAL-FU-MAIN-6811218D12B77746D613-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-6811218d12b77746d613-proof.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-main-6811218d12b77746d613-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-FU-MAIN-6811218D12B77746D613-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'train-gates-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-FU-MAIN-6811218D12B77746D613-PROOF', stateRoot: root, runId: 'train-gates-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
