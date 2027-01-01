import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-main-types-a2608f0593f2-proof.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-MAIN-TYPES-A2608F0593F2-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-main-types-a2608f0593f2-proof.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/goal-main-types-a2608f0593f2-proof.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/goal-main-types-a2608f0593f2-proof.json';

test('MAIN-TYPES repair proof is registered and green on both engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`supervisors/${id}`]).toEqual({
    expect: 'green',
    reason: 'The graph scenario typechecks, succeeds with stand-ins, previews safely and refuses unapproved starts.',
    greenSince: id,
  });

  const stateRoot = mkdtempSync(join(tmpdir(), 'repair-58846-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'repair-58846-proof',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
