import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './promise-kept-elan-sim-bind-organ.js';

test('registered organ promise holds for seeds 1..3', async () => {
  expect(loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'PROMISE-KEPT-ELAN-SIM-BIND-ORGAN')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'organ-promise-'));
  try {
    for (const seed of [1, 2, 3]) {
      const ctx = { seed, universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      if (!result.ok) throw new Error(`seed ${seed}: ${result.diff}`);
      expect(result).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
