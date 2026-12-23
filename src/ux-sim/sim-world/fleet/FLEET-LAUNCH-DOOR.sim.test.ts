import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FLEET-LAUNCH-DOOR.js';

test('fleet/FLEET-LAUNCH-DOOR passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/FLEET-LAUNCH-DOOR.yaml'), 'utf8')).toContain('id: FLEET-LAUNCH-DOOR');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/FLEET-LAUNCH-DOOR.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/FLEET-LAUNCH-DOOR']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-launch-door-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'FLEET-LAUNCH-DOOR', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
