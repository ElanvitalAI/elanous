import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { lintSimPackOwners } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT as packRoot } from '../world-registry.js';

test('SPOT-FORECAST-SERVABLE-DEMAND has one owner across worlds', () => {
  const shard = join(packRoot, 'packs/ops/spot-forecast-servable-demand.yaml');
  expect(lintSimPackOwners(packRoot, new Set([shard]))).toEqual([]);
}, 30_000); // Owner lint reads every world pack.

test('ops/SPOT-FORECAST-SERVABLE-DEMAND shares relay slots and reuses workers on the next tick', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'spot-forecast-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops', seed: 1, engine: 'graph', only: 'SPOT-FORECAST-SERVABLE-DEMAND', runDir, packRoot,
      expectFile: join(packRoot, 'expect/ops/spot-forecast-servable-demand.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: 'SPOT-FORECAST-SERVABLE-DEMAND', verdict: 'pass' })]);
    const events = readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { kind: string; data: unknown });
    expect(events.filter(e => e.kind === 'guardian-tick').map(e => e.data)).toMatchObject([
      { slots: 0, launches: 0, stages: [] },
      { slots: 6, launches: 2, stages: ['impl', 'impl'] },
      { slots: 6, launches: 2, forecast: [['impl', 39, 6, 2], ['review', 6, 0, 0]] },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000); // Includes pack discovery and three guardian walks.
