import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { runRailAsksAfterRollbackProof } from './GOAL-FLEET-CANARY-AFTER-RAIL-PROOF.js';

test('rollback proof and landing admission run on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-58963-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-58963-PROOF', stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('rollback proof uses the simulated outer watcher on both paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-58963-watcher-'));
  try {
    const result = await runRailAsksAfterRollbackProof(root);
    expect(result.failures).toEqual([]);
    expect((result.summary.auto as { outerLaunches: number }).outerLaunches).toBeGreaterThan(0); // 출처: #60209 auto install must exercise the simulated watcher
    expect((result.summary.manual as { outerLaunches: number }).outerLaunches).toBeGreaterThan(0); // 출처: #60209 manual install must exercise the simulated watcher
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
