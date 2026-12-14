import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

const scenario = 'CHILD-PROGRESS-LIFECYCLE';
for (const seed of [1, 2, 3]) {
  test(`code-edit/${scenario} preserves completed scrollback (seed ${seed})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'child-progress-lifecycle-'));
    try {
      const result = await runSimWorlds({
        worldId: 'code-edit',
        only: scenario,
        seed,
        engine: 'graph',
        stateRoot,
        runId: `child-progress-lifecycle-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => [row.scenario, row.verdict, row.diffFirstLine]))
        .toEqual([[scenario, 'pass', null]]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
