import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CONFLICT-REPAIRED-ON-SPOT.js';

test('fleet/CONFLICT-REPAIRED-ON-SPOT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/CONFLICT-REPAIRED-ON-SPOT.yaml'), 'utf8')).toContain('id: CONFLICT-REPAIRED-ON-SPOT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/CONFLICT-REPAIRED-ON-SPOT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/CONFLICT-REPAIRED-ON-SPOT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repairs-ahead-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CONFLICT-REPAIRED-ON-SPOT', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
