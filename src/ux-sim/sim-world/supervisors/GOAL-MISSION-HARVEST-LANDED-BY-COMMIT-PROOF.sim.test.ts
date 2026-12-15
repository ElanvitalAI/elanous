import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { landedByCommitScene, simWorldScenarios } from './GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF.js';

test('supervisors/GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF.yaml'), 'utf8')).toContain('id: GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mission-landed-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-mission-landed-dbg-'));
      try { console.error(JSON.stringify((await landedByCommitScene(dir)).observed, null, 1).slice(0, 5000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
