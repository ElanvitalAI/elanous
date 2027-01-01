import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63125-PROOF.js';

test('guest announcement and count remain reachable from the real CLI', async () => {
  const id = 'GOAL-LAND-REPAIR-63125-PROOF';
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-63125-PROOF.yaml', 'utf8'))).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-63125-PROOF.ts' }] });
  expect(JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-63125-PROOF.json', 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'land-63125-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-63125', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240000);
