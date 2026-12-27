import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-47192-PROOF.js';

test('GOAL-LAND-REPAIR-47192-PROOF is green through the supervisor entrypoint', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-47192-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-47192-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
