import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const scene of ['GOAL-PREGATE-HOSTS-LIST-TO-LEDGER-PROOF', 'GOAL-REVIEW-FIX-48926-PROOF']) {
  const seed = 1;
  test(`supervisors/${scene} isolated scene seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'pregate-scene-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'graph', only: scene,
        stateRoot, runId: `pregate-owner-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([['graph', scene, 'pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
}
