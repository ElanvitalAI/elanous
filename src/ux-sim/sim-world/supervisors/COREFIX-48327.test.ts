import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as second } from './COREFIX-48327-2.js';

for (const scenario of second) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-48327-'));
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 });
    const ctx: SimWorldScenarioContext = { universeRoot, world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, random: () => 0.5, device() { throw new Error('No devices'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder };
    try { expect(await scenario.run(ctx)).toEqual({ ok: true }); }
    finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
