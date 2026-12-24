import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-GRID.js';

for (const id of ['GREEN-GRID-G1', 'GREEN-GRID-G2']) for (const seed of [1, 2, 3]) test(`green-grid/${id} seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-grid-'));
  try {
    const ctx = { world: 'green-grid', scenarioId: id, seed, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios.find(s => s.id === id)!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000);
