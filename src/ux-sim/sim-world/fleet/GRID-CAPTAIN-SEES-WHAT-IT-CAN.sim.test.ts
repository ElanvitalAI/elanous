import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GRID-CAPTAIN-SEES-WHAT-IT-CAN.js';

test('fleet/GRID-CAPTAIN-SEES-WHAT-IT-CAN', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-sees-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'GRID-CAPTAIN-SEES-WHAT-IT-CAN', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
