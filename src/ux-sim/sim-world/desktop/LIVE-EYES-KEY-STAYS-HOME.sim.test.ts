import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LIVE-EYES-KEY-STAYS-HOME.js';

for (const seed of [1, 2, 3]) test(`LIVE-EYES-KEY-STAYS-HOME seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'live-key-home-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
