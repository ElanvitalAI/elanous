import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PREPARED-AFTER-THE-PLACE-IS-TAKEN.js';

test('fleet/PREPARED-AFTER-THE-PLACE-IS-TAKEN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/PREPARED-AFTER-THE-PLACE-IS-TAKEN.yaml'), 'utf8')).toContain('id: PREPARED-AFTER-THE-PLACE-IS-TAKEN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/PREPARED-AFTER-THE-PLACE-IS-TAKEN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/PREPARED-AFTER-THE-PLACE-IS-TAKEN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-prepared-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'PREPARED-AFTER-THE-PLACE-IS-TAKEN', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
