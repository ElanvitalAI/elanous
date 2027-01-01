import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-d2c8b5595d4b30ab5013-rest-remaining.js';

test('the supervisor scene answers duplicated questions only once', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hand-question-scene-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'FU-MAIN-D2C8B5595D4B30AB5013-REST-REMAINING', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
