import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './promise-kept-weave-port-switch.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { runSimWorlds } from '../kernel.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';

test('PROMISE-KEPT-WEAVE-PORT-SWITCH (seeds 1–3; fleet switch, rollback, and run pinning)', async () => {
  const row = loadSimWorldPack('fleet', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(item => item.id === 'PROMISE-KEPT-WEAVE-PORT-SWITCH');
  expect(row?.module).toBe('src/ux-sim/sim-world/fleet/promise-kept-weave-port-switch.ts');
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), 'weave-port-switch-'));
    try {
      const ctx = { seed, universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);

test('fleet switch and expectation guard pass through the registered supervisor scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-65072-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-65072-PROOF', stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.observedReason, row.diffFirstLine])).toEqual([['pass', null, null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #65072
}, 120_000);
