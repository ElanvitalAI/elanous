import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './EVERY-SHIPMENT-CHECKS-ITS-TYPES.js';

test('every shipment checks types on its worker', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-every-shipment-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'EVERY-SHIPMENT-CHECKS-ITS-TYPES', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
