import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { discoverShardPackScenarios } from '../shard-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-fleet-host-multi-batch-proof.js';

test('supervisors/GOAL-FLEET-HOST-MULTI-BATCH-PROOF is discovered from expect shard and passes seeds 1..2', async () => {
  const worldsRoot = resolve(import.meta.dir, '../../worlds');
  const repoRoot = resolve(import.meta.dir, '../../../..');
  const discovered = discoverShardPackScenarios('supervisors', worldsRoot, { repoRoot });
  expect(discovered).toContainEqual({
    id: 'GOAL-FLEET-HOST-MULTI-BATCH-PROOF',
    module: 'src/ux-sim/sim-world/supervisors/goal-fleet-host-multi-batch-proof.ts',
  });

  const table = JSON.parse(
    readFileSync(join(worldsRoot, 'expect/supervisors/goal-fleet-host-multi-batch-proof.json'), 'utf8'),
  ) as { entries: Record<string, { expect: string; greenSince?: string }> };
  const entry = table.entries['supervisors/GOAL-FLEET-HOST-MULTI-BATCH-PROOF'];
  expect(entry?.expect).toBe('green');
  expect(entry?.greenSince).toBe('2026-12-11');

  const scenario = simWorldScenarios[0]!;
  expect(scenario.id).toBe('GOAL-FLEET-HOST-MULTI-BATCH-PROOF');

  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2]) {
      const root = mkdtempSync(join(tmpdir(), `fleet-multi-batch-${engine}-s${seed}-`));
      try {
        const ctx: SimWorldScenarioContext = {
          world: 'supervisors',
          scenarioId: scenario.id,
          seed,
          engine,
          universeRoot: root,
          now: () => new Date('2026-12-11T06:54:00.000Z'),
          sleep: async () => {},
          recorder: createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: scenario.id, seed, engine }),
          log: () => {},
        } as unknown as SimWorldScenarioContext;
        const result = await scenario.run(ctx);
        expect(result).toEqual({ ok: true });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
}, 60_000);
