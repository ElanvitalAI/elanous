import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63451-PROOF.js';

test('CLI boot keeps explicit real and fleet test isolation on newer main', async () => {
  const repo = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-63451-PROOF.yaml'), 'utf8')).toContain('id: GOAL-LAND-REPAIR-63451-PROOF');
  const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-63451-PROOF.json'), 'utf8'));
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-63451-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-63451-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (type: string, data: unknown) => events.push({ type, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ type: 'cli.brain-modes', data: { explicitReal: 'real', fleetFake: 'fake', testFake: 'fake', explicitFake: 'fake' } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 90_000);
