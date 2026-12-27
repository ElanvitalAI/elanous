import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-RTCU-LAYER-BADGE-ON-CARD-PROOF.js';

test('GOAL-RTCU-LAYER-BADGE-ON-CARD-PROOF: layer row at the live chat entry point', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'GOAL-RTCU-LAYER-BADGE-ON-CARD-PROOF')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'layer-card-'));
  try {
    const scenario = simWorldScenarios[0]!;
    // Source: cell contract proof_budget.seeds = 2.
    for (const seed of [1, 2]) {
      expect(await scenario.run({
        world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
        random: () => 0, device: () => { throw new Error('no device'); },
        readProduct: () => { throw new Error('Unexpected product read'); },
        recorder: { event() {} } as unknown as SimWorldScenarioContext['recorder'],
      })).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
