import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PLACE-PASS-READS-FIRST.js';

test('fleet/PLACE-PASS-READS-FIRST', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/PLACE-PASS-READS-FIRST.yaml'), 'utf8')).toContain('id: PLACE-PASS-READS-FIRST');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/PLACE-PASS-READS-FIRST.json'), 'utf8'));
  expect(doc.entries['fleet/PLACE-PASS-READS-FIRST'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-place-reads-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'PLACE-PASS-READS-FIRST', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
