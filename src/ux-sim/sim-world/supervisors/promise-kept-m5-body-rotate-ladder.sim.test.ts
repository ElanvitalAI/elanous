import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios } from './promise-kept-m5-body-rotate-ladder.js';
import pinned from '../../worlds/expect/supervisors/promise-kept-m5-body-rotate-ladder.json';

test('timed-out body turn rotates through all four ladder stages and commits once', async () => {
  const scene = simWorldScenarios[0]!;
  const row = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(r => r.id === scene.id);
  expect(row?.module).toBe('src/ux-sim/sim-world/supervisors/promise-kept-m5-body-rotate-ladder.ts');
  expect(pinned.entries['supervisors/PROMISE-KEPT-M5-BODY-ROTATE-LADDER'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'promise-kept-m5-rotate-'));
  try {
    const ctx = { universeRoot, scenarioId: scene.id, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
