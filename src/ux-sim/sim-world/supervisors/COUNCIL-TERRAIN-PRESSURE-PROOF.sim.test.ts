import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COUNCIL-TERRAIN-PRESSURE-PROOF.js';

test('supervisors/COUNCIL-TERRAIN-PRESSURE-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/COUNCIL-TERRAIN-PRESSURE-PROOF.yaml'), 'utf8')).toContain('id: COUNCIL-TERRAIN-PRESSURE-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/COUNCIL-TERRAIN-PRESSURE-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/COUNCIL-TERRAIN-PRESSURE-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['COUNCIL-TERRAIN-PRESSURE-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-terrain-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'COUNCIL-TERRAIN-PRESSURE-PROOF', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
