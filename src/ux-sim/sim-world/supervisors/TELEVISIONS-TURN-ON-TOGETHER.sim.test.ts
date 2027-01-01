import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'TELEVISIONS-TURN-ON-TOGETHER';

test('television scene is registered', () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  const module = `src/ux-sim/sim-world/supervisors/${id}.ts`;
  expect(sceneModule('supervisors', id)).toBe(module);
  const pack = Bun.YAML.parse(readFileSync(`src/ux-sim/worlds/packs/supervisors/${id}.yaml`, 'utf8')) as { schema: number; world: string; scenarios: { id: string; module: string }[] };
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module }] });
});

test('repair proof runs the real television scene with main shortcut support', async () => {
  const proof = 'GOAL-LAND-REPAIR-64403-PROOF';
  expect(simWorldScenes('supervisors')?.has(proof)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'televisions-repair-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: proof, expectBaseFile: `src/ux-sim/worlds/expect/supervisors/${proof}.json`, runId: proof, stateRoot, isolate: 'inline' });
    expect(summary.scenarios.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000); // source: #64403; wait-reason: the real runner and door execute asynchronously

test('television scene passes both engines for seeds 1 through 3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'televisions-scene-'));
  try {
    for (const seed of [1, 2, 3]) { // not-policy: requested evidence seeds
      const summary = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: id, expectBaseFile: `src/ux-sim/worlds/expect/supervisors/${id}.json`, runId: `${id}-${seed}`, stateRoot, isolate: 'inline' });
      expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
        [id, 'legacy', 'green', 'pass', 'pass'],
        [id, 'graph', 'green', 'pass', 'pass'],
      ]);
      expect(summary.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000); // wait-reason: the real runner and door execute asynchronously
