import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DESIGN-REAL-SCREENS.js';

for (const seed of [1, 2]) test(`DESIGN-REAL-SCREENS seed ${seed}`, async () => {
  assert.ok(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'DESIGN-REAL-SCREENS'));
  const universeRoot = mkdtempSync(join(tmpdir(), 'design-real-screens-'));
  try {
    assert.deepEqual(await simWorldScenarios[0].run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext), { ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
