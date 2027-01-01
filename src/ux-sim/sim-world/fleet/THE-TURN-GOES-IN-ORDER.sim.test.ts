import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './THE-TURN-GOES-IN-ORDER.js';

test('fleet/THE-TURN-GOES-IN-ORDER passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/THE-TURN-GOES-IN-ORDER.yaml'), 'utf8')).toContain('id: THE-TURN-GOES-IN-ORDER');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/THE-TURN-GOES-IN-ORDER.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/THE-TURN-GOES-IN-ORDER']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-turn-line-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'THE-TURN-GOES-IN-ORDER', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
