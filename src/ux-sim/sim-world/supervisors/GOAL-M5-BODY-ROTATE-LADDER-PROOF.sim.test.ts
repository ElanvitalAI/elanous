import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios } from './GOAL-M5-BODY-ROTATE-LADDER-PROOF.js';
import pinned from '../../worlds/expect/supervisors/GOAL-M5-BODY-ROTATE-LADDER-PROOF.json';

test('four-rung rotation has a registered, pinned scene and stops at each successful door', async () => {
  const scene = simWorldScenarios[0]!;
  const row = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(row => row.id === scene.id);
  expect(row?.module).toBe('src/ux-sim/sim-world/supervisors/GOAL-M5-BODY-ROTATE-LADDER-PROOF.ts');
  expect(pinned.entries['supervisors/GOAL-M5-BODY-ROTATE-LADDER-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'm5-rotate-ladder-'));
  const events: Array<{ winner: string; failure: string; calls: string[] }> = [];
  try {
    const ctx = { universeRoot, scenarioId: scene.id, recorder: { event(_kind: string, data: unknown) {
      events.push(data as typeof events[number]);
    } } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    // Independent literal oracle for the complete ladder and all failure classes.
    for (const failure of ['unavailable', 'rate-limit', 'timeout']) {
      expect(events.filter(e => e.failure === failure).map(e => e.calls)).toEqual([
        ['native'],
        ['native', 'fleet-child-harness'],
        ['native', 'fleet-child-harness', 'subagent'],
        ['native', 'fleet-child-harness', 'subagent', 'mission'],
        ['native', 'fleet-child-harness', 'subagent', 'mission'],
      ]);
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
