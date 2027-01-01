import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/GOAL-FU-MAIN-8907FFBACF5303362B79-PROOF.js';

const id = 'GOAL-FU-MAIN-8907FFBACF5303362B79-PROOF';

test('land graph proof is registered and measures the named CLI test on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-fu-main-8907ffbacf5303362b79-proof.yaml', 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: `src/ux-sim/sim-world/supervisors/${id}.ts` }],
  });
  const root = mkdtempSync(join(tmpdir(), 'land-graph-scene-test-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-graph-scene-test', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'xfail', 'The land graph CLI scratch-universe test fails'],
      ['graph', 'xfail', 'The land graph CLI scratch-universe test fails'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
