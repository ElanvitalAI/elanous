import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/land/post-land-core-58518-rest-e1.js';

const id = 'POST-LAND-CORE-58518-REST-E1';
const modulePath = 'src/ux-sim/sim-world/land/post-land-core-58518-rest-e1.ts';
const packPath = 'src/ux-sim/worlds/packs/land/post-land-core-58518-rest-e1.yaml';
const expectPath = 'src/ux-sim/worlds/expect/land/post-land-core-58518-rest-e1.json';

test('land repair 61800 preserves both sides of the post-land scene', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'land',
    scenarios: [{ id, module: modulePath }],
  });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`land/${id}`]).toEqual({
    expect: 'green',
    greenSince: '2026-12-29',
    reason: 'Preserve ordinary main land parsing and the existing post-land proof, pin the four delivered PR #58518 supervisor mail repairs (E1), and verify synthetic non-reported inputs retain their current intakeOrganMail results (C1/U1).',
  });

  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-61800-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-61800-proof',
      worldId: 'land',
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
