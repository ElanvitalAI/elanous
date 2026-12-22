import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rtcu-screen-ledger-secret-mask.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2]) test(`RTCU-SCREEN-LEDGER-SECRET-MASK seed ${seed}`, async () => {
  expect(loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === simWorldScenarios[0]!.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'secret-mask-'));
  const events: string[] = [];
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed,
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events).toContain('rtcu.secret-mask.verified');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
