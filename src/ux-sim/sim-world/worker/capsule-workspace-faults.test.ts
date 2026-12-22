import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupDeathScene, diskFullScene } from './capsule-workspace-faults.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void> | void) => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-workspace-faults-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

for (const seed of [1, 2, 3]) {
  test(`disk full keeps the live folder and the dead work: seed ${seed}`, () => inRoot(root => {
    expect(diskFullScene(join(root, String(seed)))).toMatchObject({ ok: true });
  }), 60_000);
  test(`a death after salvage finishes on the next sweep: seed ${seed}`, () => inRoot(root => {
    expect(cleanupDeathScene(join(root, String(seed)))).toMatchObject({ ok: true });
  }), 60_000);
}

test('both fault scenes pass on both SimKit engines', () => inRoot(async root => {
  const seen: string[][] = [];
  for (const only of ['GOAL-CAPSULE-WORKSPACE-FAULTS-DISK-FULL-PROOF', 'CAPSULE-WORKSPACE-FAULTS-CLEANUP-DEATH']) {
    const result = await runSimWorlds({
      worldId: 'worker', seed: 1, engine: 'both', only,
      stateRoot: join(root, only), runId: 'capsule-workspace-faults', expectBaseFile: null, isolate: 'inline',
    });
    seen.push(...result.scenarios.map(s => [s.scenario, s.engine, s.verdict]));
  }
  expect(seen).toEqual([
    ['GOAL-CAPSULE-WORKSPACE-FAULTS-DISK-FULL-PROOF', 'legacy', 'pass'],
    ['GOAL-CAPSULE-WORKSPACE-FAULTS-DISK-FULL-PROOF', 'graph', 'pass'],
    ['CAPSULE-WORKSPACE-FAULTS-CLEANUP-DEATH', 'legacy', 'pass'],
    ['CAPSULE-WORKSPACE-FAULTS-CLEANUP-DEATH', 'graph', 'pass'],
  ]);
}), 180_000);
