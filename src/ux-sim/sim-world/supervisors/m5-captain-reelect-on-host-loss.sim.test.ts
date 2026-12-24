import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('host disconnect elects exactly one new captain through the registered supervisor scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-host-loss-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        worldId: 'supervisors', only: 'GOAL-M5-CAPTAIN-REELECT-ON-HOST-LOSS-PROOF', engine: 'graph',
        seed, runId: `host-loss-${seed}`, stateRoot: root, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
