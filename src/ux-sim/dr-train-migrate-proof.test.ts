import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/ops/dr-train-migrate.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'DR-TRAIN-MIGRATE';
const modulePath = 'src/ux-sim/sim-world/ops/dr-train-migrate.ts';
const packPath = 'src/ux-sim/worlds/packs/land/dr-train-migrate.yaml';
const expectPath = 'src/ux-sim/worlds/expect/land/dr-train-migrate.json';

test('registered DR train migration scene passes on both SimKit engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'land',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`land/${id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'dr-train-migrate-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'land',
      seed: 1,
      engine: 'both',
      only: id,
      stateRoot: root,
      runId: 'dr-train-migrate-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 360000);
