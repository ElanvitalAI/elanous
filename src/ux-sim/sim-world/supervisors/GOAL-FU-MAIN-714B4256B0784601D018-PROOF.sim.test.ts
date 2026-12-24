import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { discoverShardPackScenarios } from '../shard-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-714B4256B0784601D018-PROOF.js';

test('recovery proof is discovered and runs the actual test and conductor nodes', async () => {
  const id = 'GOAL-FU-MAIN-714B4256B0784601D018-PROOF';
  expect(discoverShardPackScenarios('supervisors', resolve(import.meta.dir, '../../worlds'), { repoRoot: resolve(import.meta.dir, '../../../..') })).toContainEqual({ id, module: `src/ux-sim/sim-world/supervisors/${id}.ts` });
  const root = mkdtempSync(join(tmpdir(), 'recovery-714b-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'legacy', universeRoot: root, now: () => new Date('2026-12-23T12:00:00Z'), sleep: async () => {}, recorder: createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: id, seed: 1, engine: 'legacy' }), log: () => {} } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
