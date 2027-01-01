import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './captain-spreads-grids.js';

test('fleet/CAPTAIN-SPREADS-GRIDS at two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-spreads-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = { world: 'fleet', scenarioId: 'CAPTAIN-SPREADS-GRIDS', seed, engine: 'fleet', universeRoot: join(root, String(seed)), recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
