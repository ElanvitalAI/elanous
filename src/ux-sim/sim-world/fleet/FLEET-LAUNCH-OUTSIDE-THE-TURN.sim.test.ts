import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FLEET-LAUNCH-OUTSIDE-THE-TURN.js';

test('fleet/FLEET-LAUNCH-OUTSIDE-THE-TURN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/FLEET-LAUNCH-OUTSIDE-THE-TURN.yaml'), 'utf8')).toContain('id: FLEET-LAUNCH-OUTSIDE-THE-TURN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/FLEET-LAUNCH-OUTSIDE-THE-TURN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/FLEET-LAUNCH-OUTSIDE-THE-TURN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-launch-outside-turn-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'FLEET-LAUNCH-OUTSIDE-THE-TURN', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
