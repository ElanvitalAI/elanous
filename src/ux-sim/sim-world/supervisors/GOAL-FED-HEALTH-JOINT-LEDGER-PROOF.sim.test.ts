import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FED-HEALTH-JOINT-LEDGER-PROOF.js';

test('supervisors/GOAL-FED-HEALTH-JOINT-LEDGER-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-FED-HEALTH-JOINT-LEDGER-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-FED-HEALTH-JOINT-LEDGER-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-FED-HEALTH-JOINT-LEDGER-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-FED-HEALTH-JOINT-LEDGER-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-FED-HEALTH-JOINT-LEDGER-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fed-health-joint-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-FED-HEALTH-JOINT-LEDGER-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
