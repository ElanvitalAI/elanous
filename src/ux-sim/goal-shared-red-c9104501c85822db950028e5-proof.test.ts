import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/goal-shared-red-c9104501c85822db950028e5-proof.js';

const SCENARIO = 'GOAL-SHARED-RED-C9104501C85822DB950028E5-PROOF';

test('catalog literal proof runs through both supervisor world engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([SCENARIO]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-shared-red-c9104501c85822db950028e5-proof.yaml', 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id: SCENARIO, module: 'src/ux-sim/sim-world/supervisors/goal-shared-red-c9104501c85822db950028e5-proof.ts' }],
  });
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-shared-red-c9104501c85822db950028e5-proof.json', 'utf8'));
  expect(table.entries[`supervisors/${SCENARIO}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'goal-shared-red-c9104501c85822db950028e5-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: SCENARIO, stateRoot: root, runId: 'goal-shared-red-c9104501c85822db950028e5', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null, null], ['graph', 'pass', null, null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
