import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('mission worker enforces the environment contract and checks provider leases before spawn', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'mission-env-lease-'));
  const scene = 'MISSION-ENV-ALLOWLIST-SECRET-LEASE';
  try {
    const report = await runSimWorlds({
      worldId: 'worker', seed: 1, engine: 'both', only: scene, stateRoot,
      runId: 'mission-env-lease', expectBaseFile: null, isolate: 'inline',
    });
    expect(report.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      [scene, 'pass'], [scene, 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
