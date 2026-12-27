import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GATE-MIRROR-MAIN-IS-FRESH.js';

test('fleet/GATE-MIRROR-MAIN-IS-FRESH passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/GATE-MIRROR-MAIN-IS-FRESH.yaml'), 'utf8')).toContain('id: GATE-MIRROR-MAIN-IS-FRESH');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/GATE-MIRROR-MAIN-IS-FRESH.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/GATE-MIRROR-MAIN-IS-FRESH']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mirror-fresh-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'GATE-MIRROR-MAIN-IS-FRESH', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
