import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-46911-PROOF.js';

const id = 'GOAL-LAND-REPAIR-46911-PROOF';
const ref = `supervisors/${id}`;

test('GOAL-LAND-REPAIR-46911-PROOF resolves to registered module and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-46911-PROOF.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-46911-PROOF.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test('GOAL-LAND-REPAIR-46911-PROOF scene is green on 5 seeds', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'goal-land-repair-46911-'));
    try {
      const events: unknown[] = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: id,
        seed,
        engine: 'legacy',
        universeRoot,
        random: () => 0.5,
        device: () => { throw new Error('unused'); },
        recorder: { event: (_k: string, d: unknown) => events.push(d) },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.length).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 60_000);
