import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF.js';

test('supervisors/GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF']);
  for (const seed of [1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-judge-refusal-cache-'));
    const events: Array<{ type: string; data: unknown }> = [];
    try {
      const ctx = {
        world: 'supervisors', scenarioId: 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF', seed, engine: 'graph', universeRoot,
        recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
        random: () => 0.5, device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.map(e => e.type)).toEqual(['judge.refusal-cache']);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 300_000);
