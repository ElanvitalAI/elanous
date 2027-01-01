import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the persona repair scene is registered and passes both engines', async () => {
  const id = 'FU-MAIN-09B97AA15663E88D7189-REST-REMAINING';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id, module: 'src/ux-sim/sim-world/supervisors/FU-MAIN-09B97AA15663E88D7189-REST-REMAINING.ts',
  });
  const doc = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/supervisors', `${id}.json`), 'utf8'));
  expect(doc.entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'persona-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1,
      stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
