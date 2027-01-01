import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-67316-proof.js';

const id = 'GOAL-LAND-REPAIR-67316-PROOF';

test('PR 67316 proof runs the repaired viewer registry on both engines', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-land-repair-67316-proof.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/goal-land-repair-67316-proof.ts' }],
  });
  const root = mkdtempSync(join(tmpdir(), 'goal-land-repair-67316-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root,
      runId: 'goal-land-repair-67316-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map((row) => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
