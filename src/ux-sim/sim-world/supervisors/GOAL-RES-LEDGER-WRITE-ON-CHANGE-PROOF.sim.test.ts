import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF.js';

test('supervisors/GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF.yaml'), 'utf8')).toContain('id: GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF']);
  const universeRoot = mkdtempSync(join('/tmp', 'sim-res-ledger-woc-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-RES-LEDGER-WRITE-ON-CHANGE-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const seed2 = await simWorldScenarios[0]!.run({ ...ctx, seed: 2 });
    expect(seed2).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
