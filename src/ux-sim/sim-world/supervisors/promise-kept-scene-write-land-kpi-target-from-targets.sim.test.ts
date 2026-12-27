import { describe, expect, test } from 'bun:test';
import { simWorldScenarios } from './promise-kept-scene-write-land-kpi-target-from-targets';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('PROMISE-KEPT-SCENE-WRITE-LAND-KPI-TARGET-FROM-TARGETS', () => {
  test('registers through the shipped world pack loader', () => {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((scenario) => scenario.id === 'PROMISE-KEPT-SCENE-WRITE-LAND-KPI-TARGET-FROM-TARGETS')).toBe(true);
  });
  test('runs through the shipped world entry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'promise-kept-world-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'PROMISE-KEPT-SCENE-WRITE-LAND-KPI-TARGET-FROM-TARGETS', stateRoot: root, runId: 'promise-kept-world', expectBaseFile: null, isolate: 'inline' });
      expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);
  for (const seed of [1, 2, 3]) {
    test(`keeps every LAND-KPI core row on seed ${seed}`, async () => {
      const result = await simWorldScenarios[0].run({
        seed,
        universeRoot: `/tmp/promise-kept-land-kpi-${seed}`,
        recorder: { event() {} },
      });
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.events.map((entry) => entry.kind)).toEqual([
        'existing-scene',
        'lands-per-hour-target',
        'refusal-kpi',
        'counterfactual-red',
        'restoration',
      ]);
    });
  }
});
