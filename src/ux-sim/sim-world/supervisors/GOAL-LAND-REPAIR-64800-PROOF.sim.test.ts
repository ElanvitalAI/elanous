import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64800-PROOF.js';

test('LAND-REPAIR-64800 scene runs JUDGE-VIA-FLEET-BODY through product functions', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-64800-PROOF.yaml'), 'utf8')).toContain('id: GOAL-LAND-REPAIR-64800-PROOF');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-64800-PROOF.json'), 'utf8'));
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-64800-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-64800-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-LAND-REPAIR-64800-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (type: string, data: unknown) => events.push({ type, data }) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.some(e => e.type === 'judge.recovery')).toBe(true);
    expect(events.some(e => e.type === 'judge.forecast')).toBe(true);
    expect(events.some(e => e.type === 'judge.concurrency')).toBe(true);
    expect(events.some(e => e.type === 'land-repair.64800')).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000); // source: #64800
