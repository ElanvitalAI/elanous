import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from '../ops/fu-recovery-98f7731b2fc7d707f353-20.js';
import { createSimWorldRecorder } from '../recorder.js';
import { discoverShardPackScenarios } from '../shard-registry.js';
import type { SimWorldScenarioContext } from '../types.js';

test('CLEAR-FU-49226: real review-fleet recovery scene is registered, green, and passes', async () => {
  const worldsRoot = resolve(import.meta.dir, '../../worlds');
  const repoRoot = resolve(import.meta.dir, '../../../..');
  const id = 'FU-RECOVERY-98F7731B2FC7D707F353-20';
  expect(discoverShardPackScenarios('ops', worldsRoot, { repoRoot })).toContainEqual({
    id, module: 'src/ux-sim/sim-world/ops/fu-recovery-98f7731b2fc7d707f353-20.ts',
  });
  const table = JSON.parse(readFileSync(join(worldsRoot, 'expect/ops/fu-recovery-98f7731b2fc7d707f353-20.json'), 'utf8'));
  const entry = table.entries[`ops/${id}`];
  expect(entry.expect).toBe('green');
  expect(entry.greenSince).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const scenario = simWorldScenarios.find(s => s.id === id)!;
  expect(scenario).toBeDefined();
  for (const engine of ['legacy', 'graph'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'clear-fu-49226-'));
    try {
      const ctx = {
        world: 'ops', scenarioId: id, seed: 1, engine, universeRoot: root,
        now: () => new Date('2026-12-21T00:00:00Z'), sleep: async () => {},
        recorder: createSimWorldRecorder({ dir: join(root, 'rec'), world: 'ops', scenario: id, seed: 1, engine }),
        log: () => {},
      } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);
