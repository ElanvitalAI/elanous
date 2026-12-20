import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.js';

test('supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.yaml'), 'utf8')).toContain('id: GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-core-label-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
