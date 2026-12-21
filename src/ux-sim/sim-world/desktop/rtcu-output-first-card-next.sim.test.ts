import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './rtcu-output-first-card-next.js';

test('RTCU-OUTPUT-FIRST-CARD-NEXT: one result card and process link at the live entry point', async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'RTCU-OUTPUT-FIRST-CARD-NEXT')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'output-next-'));
  try {
    const scenario = simWorldScenarios[0]!;
    // Source: cell contract proof_budget.seeds = 2.
    for (const seed of [1, 2]) {
      expect(await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot,
        random: () => 0, device: () => { throw new Error('no device'); },
        recorder: { event() {} } as unknown as SimWorldScenarioContext['recorder'],
      })).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
