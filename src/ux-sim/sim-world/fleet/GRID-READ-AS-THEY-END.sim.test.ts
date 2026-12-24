import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GRID-READ-AS-THEY-END.js';

test('fleet/GRID-READ-AS-THEY-END', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-read-end-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'GRID-READ-AS-THEY-END', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
