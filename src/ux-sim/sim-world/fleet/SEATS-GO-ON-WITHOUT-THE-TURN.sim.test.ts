import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SEATS-GO-ON-WITHOUT-THE-TURN.js';

test('fleet/SEATS-GO-ON-WITHOUT-THE-TURN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/SEATS-GO-ON-WITHOUT-THE-TURN.yaml'), 'utf8')).toContain('id: SEATS-GO-ON-WITHOUT-THE-TURN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/SEATS-GO-ON-WITHOUT-THE-TURN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/SEATS-GO-ON-WITHOUT-THE-TURN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-seat-notes-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'SEATS-GO-ON-WITHOUT-THE-TURN', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
