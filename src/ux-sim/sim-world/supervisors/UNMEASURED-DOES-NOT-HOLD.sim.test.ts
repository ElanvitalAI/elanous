import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './UNMEASURED-DOES-NOT-HOLD.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`UNMEASURED-DOES-NOT-HOLD seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'unmeasured-supervisor-'));
  try {
    const ctx = { universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
