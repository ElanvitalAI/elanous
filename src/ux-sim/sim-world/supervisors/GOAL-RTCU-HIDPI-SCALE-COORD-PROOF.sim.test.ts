import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-HIDPI-SCALE-COORD-PROOF.js';

test('registered scale-2 scene drives the real supervised native entry point', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === simWorldScenarios[0]!.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-hidpi-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
