import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './live-eyes-our-names.js';

for (const seed of [1, 2, 3]) test(`LIVE-EYES-OUR-NAMES seed ${seed} reports its remaining gap`, async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some((scene) => scene.id === 'LIVE-EYES-OUR-NAMES')).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'live-names-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: false, diff: 'Not yet measured: project name in heard sentence', reason: 'project vocabulary not implemented' });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
