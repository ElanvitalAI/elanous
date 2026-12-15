import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { harvestScene, simWorldScenarios } from './GOAL-MISSION-AUTO-HARVEST-PROOF.js';

test('supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF.yaml'), 'utf8')).toContain('id: GOAL-MISSION-AUTO-HARVEST-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mission-harvest-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-MISSION-AUTO-HARVEST-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-mission-harvest-dbg-'));
      try { console.error(JSON.stringify((await harvestScene(dir)).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
