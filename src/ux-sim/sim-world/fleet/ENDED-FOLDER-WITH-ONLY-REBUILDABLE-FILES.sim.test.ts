import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES.js';

test('fleet/ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES enters through the shipped cleanup port', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ended-folder-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'ENDED-FOLDER-WITH-ONLY-REBUILDABLE-FILES', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
