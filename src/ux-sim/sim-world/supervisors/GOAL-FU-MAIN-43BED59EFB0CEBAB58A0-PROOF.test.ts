import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-43BED59EFB0CEBAB58A0-PROOF.js';

const id = 'GOAL-FU-MAIN-43BED59EFB0CEBAB58A0-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-43BED59EFB0CEBAB58A0-PROOF.ts';
const repo = resolve(import.meta.dir, '../../../..');
const packPath = join(repo, 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-43bed59efb0cebab58a0-proof.yaml');
const expectPath = join(repo, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-43bed59efb0cebab58a0-proof.json');

test('GOAL-FU-MAIN proof runs through both engines with its sealed pack contract', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries?: Record<string, { expect?: string; reason?: string; greenSince?: string }>;
  };
  expect(table.entries?.[`supervisors/${id}`]).toEqual({
    expect: 'green',
    reason: 'The synthetic TC board routes bodyless organs through the listed tick, with an unbound-organ and no-ladder control.',
    greenSince: '2026-12-27',
  });

  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-60504-proof-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        stateRoot,
        runId: `land-repair-60504-proof-${seed}`,
        worldId: 'supervisors',
        only: id,
        seed,
        engine: 'both',
        isolate: 'inline',
        expectBaseFile: null,
      });
      expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
        ['legacy', 'green', 'pass', 'pass'],
        ['graph', 'green', 'pass', 'pass'],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
