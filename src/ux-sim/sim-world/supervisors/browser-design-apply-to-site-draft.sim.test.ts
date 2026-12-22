import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './browser-design-apply-to-site-draft.js';

for (const scenario of simWorldScenarios) {
  test(`${scenario.id} exercises the actual entry point`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'site-draft-sim-'));
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 });
    const ctx: SimWorldScenarioContext = { universeRoot, world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, random: () => 0.5, device() { throw new Error('No devices'); }, recorder };
    try { expect(await scenario.run(ctx)).toEqual({ ok: true }); }
    finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
