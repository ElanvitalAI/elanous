import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { lookupSimWorldExpectation, parseSimWorldExpectTable } from '../expect.js';
import { simWorldScenarios } from './GOAL-POST-LAND-CORE-65444-PROOF.js';

test('the proof pack and green expectation register the real scene', async () => {
  const id = 'GOAL-POST-LAND-CORE-65444-PROOF';
  const pack = loadSimWorldPack('land', DEFAULT_SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter((row) => row.id === id)).toEqual([{ id, module: 'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-65444-PROOF.ts' }]);
  expect(simWorldScenarios.map((row) => row.id)).toEqual([id]);
  const packText = readFileSync('src/ux-sim/worlds/packs/land/GOAL-POST-LAND-CORE-65444-PROOF.yaml', 'utf8');
  expect(packText).toContain(id);
  const text = readFileSync('src/ux-sim/worlds/expect/land/GOAL-POST-LAND-CORE-65444-PROOF.json', 'utf8');
  const table = parseSimWorldExpectTable(text);
  expect(lookupSimWorldExpectation(table, 'land', id, 'legacy')?.entry.expect).toBe('green');
  expect(lookupSimWorldExpectation(table, 'land', id, 'graph')?.entry.expect).toBe('green');
});

test('the conversation isolation scene passes through both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-65444-'));
  try {
    const run = await runSimWorlds({ stateRoot: root, runId: 'land-65444', worldId: 'land', only: 'GOAL-POST-LAND-CORE-65444-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(run.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(run.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #65444
