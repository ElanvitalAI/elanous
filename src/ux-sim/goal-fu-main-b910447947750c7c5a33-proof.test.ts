import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-fu-main-b910447947750c7c5a33-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

test('desktop recovery proof is registered and runs on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-FU-MAIN-B910447947750C7C5A33-PROOF']);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-fu-main-b910447947750c7c5a33-proof.yaml', 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id: 'GOAL-FU-MAIN-B910447947750C7C5A33-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-b910447947750c7c5a33-proof.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-main-b910447947750c7c5a33-proof.json', 'utf8'));
  expect(table.entries['supervisors/GOAL-FU-MAIN-B910447947750C7C5A33-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'train-gates-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-FU-MAIN-B910447947750C7C5A33-PROOF', stateRoot: root, runId: 'train-gates-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
