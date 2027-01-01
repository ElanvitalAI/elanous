import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './excel-summary-by-group.js';

// source: EXCEL-SUMMARY-BY-GROUP requires seeds 1–3.
for (const seed of [1, 2, 3]) {
  test(`EXCEL-SUMMARY-BY-GROUP seed ${seed}`, async () => {
    expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'EXCEL-SUMMARY-BY-GROUP')).toBe(true);
    const universeRoot = mkdtempSync(join(tmpdir(), 'excel-group-scene-'));
    try {
      const outcome = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
      expect(outcome).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
