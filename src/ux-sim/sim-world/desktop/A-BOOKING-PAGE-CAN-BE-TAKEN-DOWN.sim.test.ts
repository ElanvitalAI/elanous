import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './A-BOOKING-PAGE-CAN-BE-TAKEN-DOWN.js';

for (const seed of [1, 2]) {
  test(`A-BOOKING-PAGE-CAN-BE-TAKEN-DOWN seed ${seed}`, async () => {
    expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some((s) => s.id === 'A-BOOKING-PAGE-CAN-BE-TAKEN-DOWN')).toBe(true);
    const universeRoot = mkdtempSync(join(tmpdir(), 'booking-takedown-'));
    try {
      const outcome = await simWorldScenarios[0]!.run({
        universeRoot,
        seed,
        recorder: { event() {} },
      } as unknown as SimWorldScenarioContext);
      expect(outcome).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
