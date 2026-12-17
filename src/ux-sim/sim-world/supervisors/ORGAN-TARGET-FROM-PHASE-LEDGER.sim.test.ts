import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ORGAN-TARGET-FROM-PHASE-LEDGER.js';

test('supervisors/ORGAN-TARGET-FROM-PHASE-LEDGER sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/ORGAN-TARGET-FROM-PHASE-LEDGER.yaml'), 'utf8')).toContain('id: ORGAN-TARGET-FROM-PHASE-LEDGER');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/ORGAN-TARGET-FROM-PHASE-LEDGER.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/ORGAN-TARGET-FROM-PHASE-LEDGER']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['ORGAN-TARGET-FROM-PHASE-LEDGER']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-organ-target-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'ORGAN-TARGET-FROM-PHASE-LEDGER', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
