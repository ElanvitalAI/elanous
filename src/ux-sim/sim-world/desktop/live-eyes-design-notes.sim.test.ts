import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './live-eyes-design-notes.js';

for (const seed of [1, 2, 3]) test(`LIVE-EYES-DESIGN-NOTES seed ${seed}`, async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some((s) => s.id === 'LIVE-EYES-DESIGN-NOTES')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'design-notes-scene-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
