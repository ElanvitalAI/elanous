import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FAILURE-NOT-SHOWN-ASKS-THE-CHECK-AGAIN.js';

for (const seed of [1, 2]) test(`fleet/FAILURE-NOT-SHOWN-ASKS-THE-CHECK-AGAIN seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-not-shown-'));
  try {
    const ctx = { universeRoot, seed, world: 'fleet', scenarioId: 'FAILURE-NOT-SHOWN-ASKS-THE-CHECK-AGAIN', engine: 'graph', recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
