import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-45237-PROOF.js';

test('LAND-REPAIR-45237 scene executes the runner and observes persisted usage', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-45237-PROOF.yaml'), 'utf8')).toContain('id: GOAL-LAND-REPAIR-45237-PROOF');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-45237-PROOF.json'), 'utf8'));
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-45237-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-45237-'));
  const events: Array<{ type: string; data: any }> = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-45237-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => events.push({ type, data }) }, random: () => 0.5,
      device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('graph.kind-usage');
    expect(events[0]!.data.usage.hiddenDecision).toEqual({ detected: true, branches: [{ from: 'choose', to: 'done' }] });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
