import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-KEYBOARD-SHORTCUT-LAYER-PROOF.js';

for (const scene of simWorldScenarios) for (const seed of [1, 2]) test(`${scene.id}, seed ${seed}`, async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(
    ({ id }) => id === scene.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-shortcuts-'));
  try {
    const ctx = { universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
