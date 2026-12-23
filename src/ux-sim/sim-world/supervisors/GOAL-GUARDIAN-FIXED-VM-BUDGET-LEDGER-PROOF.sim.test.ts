import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldScenarios } from './GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF.js';

test('supervisors/GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF']);
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'sim-fixed-vm-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.type)).toEqual(['fixed-vm-budget']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
