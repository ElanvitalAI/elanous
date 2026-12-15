import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { ownerScene, simWorldScenarios } from './GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.js';

test('supervisors/GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.yaml'), 'utf8')).toContain('id: GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-review-reject-owner-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-review-reject-owner-dbg-'));
      try { console.error(JSON.stringify((await ownerScene(dir)).observed, null, 1).slice(0, 6000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
