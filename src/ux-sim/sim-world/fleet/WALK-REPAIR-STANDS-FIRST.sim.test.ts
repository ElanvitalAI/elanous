import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WALK-REPAIR-STANDS-FIRST.js';

test('fleet/WALK-REPAIR-STANDS-FIRST passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/WALK-REPAIR-STANDS-FIRST.yaml'), 'utf8')).toContain('id: WALK-REPAIR-STANDS-FIRST');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/WALK-REPAIR-STANDS-FIRST.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/WALK-REPAIR-STANDS-FIRST']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-turns-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'WALK-REPAIR-STANDS-FIRST', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
