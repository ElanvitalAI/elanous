import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MISSION-ASKS-TEST-FIRST.js';

test('fleet/MISSION-ASKS-TEST-FIRST passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/MISSION-ASKS-TEST-FIRST.yaml'), 'utf8')).toContain('id: MISSION-ASKS-TEST-FIRST');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/MISSION-ASKS-TEST-FIRST.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/MISSION-ASKS-TEST-FIRST']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mission-first-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'MISSION-ASKS-TEST-FIRST', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
