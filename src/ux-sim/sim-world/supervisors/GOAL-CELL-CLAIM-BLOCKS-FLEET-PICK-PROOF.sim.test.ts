import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { claimScene, simWorldScenarios } from './GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF.js';

test('supervisors/GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF.yaml'), 'utf8')).toContain('id: GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cell-claim-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-cell-claim-dbg-'));
      try { console.error(JSON.stringify((await claimScene(dir)).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
