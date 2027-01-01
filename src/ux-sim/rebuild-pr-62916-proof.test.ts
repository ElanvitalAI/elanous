import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { loadSimWorldPack } from './sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './sim-world/world-registry.js';

test('the workbook recovery scene is registered and runs on both engines', async () => {
  const id = 'REBUILD-PR-62916-PROOF';
  const rows = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === id);
  expect(rows).toHaveLength(1);
  const root = mkdtempSync(join(tmpdir(), 'workbook-recovery-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'workbook-recovery', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
