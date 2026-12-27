import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LAND-REPAIR-50827-REST-REMAINING.js';

test('supervisors/LAND-REPAIR-50827-REST-REMAINING sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/LAND-REPAIR-50827-REST-REMAINING.yaml'), 'utf8')).toContain('id: LAND-REPAIR-50827-REST-REMAINING');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/LAND-REPAIR-50827-REST-REMAINING.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/LAND-REPAIR-50827-REST-REMAINING']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['LAND-REPAIR-50827-REST-REMAINING']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-repair-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'LAND-REPAIR-50827-REST-REMAINING', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
