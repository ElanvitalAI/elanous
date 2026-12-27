import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-50269-2.js';

for (const scenario of simWorldScenarios) {
  test(`${scenario.id} exercises the actual entry point`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-50269-2-'));
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 });
    const ctx: SimWorldScenarioContext = { universeRoot, world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, random: () => 0.5, device() { throw new Error('No devices'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder };
    try { expect(await scenario.run(ctx)).toEqual({ ok: true }); }
    finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
