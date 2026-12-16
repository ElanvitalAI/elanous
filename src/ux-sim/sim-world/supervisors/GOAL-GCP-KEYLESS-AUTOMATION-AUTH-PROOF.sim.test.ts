import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { keylessScene, simWorldScenarios } from './GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF.js';

test('supervisors/GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF.yaml'), 'utf8')).toContain('id: GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-gcp-keyless-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-GCP-KEYLESS-AUTOMATION-AUTH-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-gcp-keyless-dbg-'));
      try { console.error(JSON.stringify((await keylessScene(dir)).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
