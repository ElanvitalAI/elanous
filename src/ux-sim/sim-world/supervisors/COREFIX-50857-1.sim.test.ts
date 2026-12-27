import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-50857-1.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

for (const scenario of simWorldScenarios) {
  test(`${scenario.id} exercises the actual entry point`, async () => {
    const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/COREFIX-50857-1.yaml'), 'utf8');
    const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/COREFIX-50857-1.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
    expect(pack).toContain('id: COREFIX-50857-1');
    expect(expectJson.entries?.['supervisors/COREFIX-50857-1']?.expect).toBe('green');
    const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-50857-1-'));
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 });
    const ctx: SimWorldScenarioContext = { universeRoot, world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, random: () => 0.5, device() { throw new Error('No devices'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder };
    try {
      const outcome = await scenario.run(ctx);
      if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
      expect(outcome).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
