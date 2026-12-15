import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF.js';

test('supervisors/GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF.yaml'), 'utf8')).toContain('id: GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-no-core-demotion-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
