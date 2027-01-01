import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-59664-PROOF.js';

test('GOAL-LAND-REPAIR-59664-PROOF keeps lease records and activity callbacks green through the supervisor entrypoint', async () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-59664-PROOF.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-59664-PROOF.json', 'utf8'));
  expect(pack).toContain('id: GOAL-LAND-REPAIR-59664-PROOF');
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-59664-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-59664-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-59664-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
