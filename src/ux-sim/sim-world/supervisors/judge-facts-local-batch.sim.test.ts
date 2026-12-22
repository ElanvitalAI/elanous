import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './judge-facts-local-batch.js';

test('supervisors/JUDGE-FACTS-LOCAL-BATCH-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-facts-local-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
