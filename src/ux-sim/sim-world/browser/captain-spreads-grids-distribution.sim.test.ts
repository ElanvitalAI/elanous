import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './captain-spreads-grids-distribution.js';

test('CAPTAIN-SPREADS-GRIDS-DISTRIBUTION serializes two conflicting writers in one grid', async () => {
  const scene = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'captain-spreads-grids-distribution-'));
  try {
    const ctx = {
      world: 'fleet',
      scenarioId: scene.id,
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: createSimWorldRecorder({ dir: universeRoot, world: 'fleet', scenario: scene.id, engine: 'graph', seed: 1 }),
      random: () => 0.5,
    } as unknown as SimWorldScenarioContext;
    const result = await scene.run(ctx);
    expect(result).toEqual({ ok: true, proof: {
      bodyIds: ['body-1', 'body-2', 'body-3', 'body-4'],
      bodyHosts: ['server-east', 'server-east', 'server-west', 'server-west'],
      grid: 'grid-captain-distribution',
      acceptedWriters: 1,
      refusedWriters: 1,
      writerOrder: ['WRITER-A', 'WRITER-A'],
      holderAfterConflict: 'WRITER-A',
      hostCounts: [2, 2],
    } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
