import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('rebuild proof is registered and runs the Nexus health scene in both engines', async () => {
  const id = 'REBUILD-PR-67126-PROOF';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'rebuild-67126-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'rebuild-67126', worldId: 'supervisors', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
