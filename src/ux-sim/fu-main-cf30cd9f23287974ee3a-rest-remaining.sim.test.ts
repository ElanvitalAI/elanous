import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/FU-MAIN-CF30CD9F23287974EE3A-REST-REMAINING.js';

const id = 'FU-MAIN-CF30CD9F23287974EE3A-REST-REMAINING';

test('terminal routing scene is registered and executes the real view regression', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(`src/ux-sim/worlds/packs/supervisors/${id}.yaml`, 'utf8'))).toEqual({
    schema: 1, world: 'supervisors', scenarios: [{ id, module: `src/ux-sim/sim-world/supervisors/${id}.ts` }],
  });
  const table = JSON.parse(readFileSync(`src/ux-sim/worlds/expect/supervisors/${id}.json`, 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'terminal-routing-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'terminal-routing', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
