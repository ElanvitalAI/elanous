import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-62029-PROOF.js';

const id = 'GOAL-LAND-REPAIR-62029-PROOF';

test('LAND-REPAIR-62029 proof is registered with a green expect row', () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-land-repair-62029-proof.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-land-repair-62029-proof.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(pack).toContain(`id: ${id}`);
  expect(expected.entries?.[`supervisors/${id}`]?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
});

test('LAND-REPAIR-62029 proof runs the repaired fanout through the supervisor entrypoint', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-62029-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-62029-proof',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'graph',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
