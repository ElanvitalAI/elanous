import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SET-VALUE-NEVER-DROPS-SILENTLY.js';

for (const seed of [1, 2]) test(`ledger alarms, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'ops-alarm-scene-'));
  try {
    const ctx = { universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
