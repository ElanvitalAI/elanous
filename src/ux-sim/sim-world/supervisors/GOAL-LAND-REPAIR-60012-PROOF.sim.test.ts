import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-60012-PROOF.js';

test('LAND-REPAIR-60012 scene mounts merged settings cards and verifies en/ko language switching', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-60012-PROOF.yaml'), 'utf8')).toContain('id: GOAL-LAND-REPAIR-60012-PROOF');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-60012-PROOF.json'), 'utf8'));
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-60012-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-60012-'));
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-LAND-REPAIR-60012-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (type: string, data: unknown) => events.push({ type, data: data as Record<string, unknown> }) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('settings-screen-words-merged');
    expect(events[0]!.data.enHasSetup).toBe(true);
    expect(events[0]!.data.koHasSetup).toBe(true);
    expect(events[0]!.data.koHasBuild).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
