import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GRID-PIECE-WITHOUT-CODE.js';

test('fleet/GRID-PIECE-WITHOUT-CODE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-words-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'GRID-PIECE-WITHOUT-CODE', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
