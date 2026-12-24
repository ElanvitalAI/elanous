import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GRID-GREEN-HQ-CHECKS.js';

test('fleet/GRID-GREEN-HQ-CHECKS', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-check-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'GRID-GREEN-HQ-CHECKS', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
