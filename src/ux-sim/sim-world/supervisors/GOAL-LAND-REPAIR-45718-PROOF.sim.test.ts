import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-45718-PROOF.js';

test('merged talk head keeps the real supervisor response path green', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-45718-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-45718-PROOF', seed: 1, engine: 'graph',
      universeRoot, recorder: { event: () => {} }, random: () => 0.5,
      device: () => { throw new Error('unexpected device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000); // Source: one seed of the real supervisor talk path takes ~8–12s on msb1 (pregate 233302 timed out at bun's 5s default) · same headroom as the other supervisor sim tests
