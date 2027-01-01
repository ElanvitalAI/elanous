import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-61753-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the live judge finds the maker and keeps eligibility restrictions', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-61753-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
