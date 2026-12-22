import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CRED-VAULT-FILL-AFTER-CLOSE.js';

const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(pack.scenarios.some(s => s.id === scene.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'cred-vault-close-'));
  try {
    expect(await scene.run({ universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext))
      .toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
