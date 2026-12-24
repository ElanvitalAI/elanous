import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ASKED-GOAL-GOES-TO-ANY-SERVER.js';

test('fleet/ASKED-GOAL-GOES-TO-ANY-SERVER passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/ASKED-GOAL-GOES-TO-ANY-SERVER.yaml'), 'utf8')).toContain('id: ASKED-GOAL-GOES-TO-ANY-SERVER');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/ASKED-GOAL-GOES-TO-ANY-SERVER.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/ASKED-GOAL-GOES-TO-ANY-SERVER']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-asked-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'ASKED-GOAL-GOES-TO-ANY-SERVER', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
