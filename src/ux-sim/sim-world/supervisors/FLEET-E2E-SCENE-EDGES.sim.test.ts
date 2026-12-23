import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './FLEET-E2E-SCENE-EDGES.js';

const id = 'FLEET-E2E-SCENE-EDGES';
const ref = `supervisors/${id}`;

test('FLEET-E2E-SCENE-EDGES is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/FLEET-E2E-SCENE-EDGES.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/FLEET-E2E-SCENE-EDGES.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test('FLEET-E2E-SCENE-EDGES passes on both engines across 5 seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-e2e-scene-edges-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: id,
        expectBaseFile: null,
        runId: `${id}-seed-${seed}`,
        stateRoot,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        isolate: 'inline',
      });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'green', 'pass', 'pass'],
        [id, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);
