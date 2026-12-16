import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

test('supervisors does not claim the judge signing scenario', () => {
  const pack = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(row => row.id === 'JUDGE-SIGN-PARALLEL')).toBe(false);
}, 30_000);

test('judge runs JUDGE-SIGN-PARALLEL on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'judge-sign-parallel-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'judge', only: 'JUDGE-SIGN-PARALLEL',
      seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null, stateRoot, runId: 'parallel',
    });
    expect(summary.scenarios.map(row => [row.world, row.engine, row.verdict])).toEqual([
      ['judge', 'legacy', 'pass'],
      ['judge', 'graph', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
