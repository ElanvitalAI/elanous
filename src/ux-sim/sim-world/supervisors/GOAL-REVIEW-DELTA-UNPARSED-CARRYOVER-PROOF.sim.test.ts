import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF.js';

test('supervisors/GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-review-delta-unparsed-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = {
        world: 'supervisors', scenarioId: 'GOAL-REVIEW-DELTA-UNPARSED-CARRYOVER-PROOF', seed, engine: 'graph',
        universeRoot: join(universeRoot, String(seed)), recorder: { event: () => {} }, random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
