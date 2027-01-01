import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
for (const seed of [1, 2]) {
  test(`OPEN-FINDINGS-CLOSED-STAGE-RED-CAUSE-HANDS seed ${seed} runs through both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), `stage-red-cause-hands-${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors', seed, engine: 'both', only: 'OPEN-FINDINGS-CLOSED-STAGE-RED-CAUSE-HANDS',
        stateRoot: root, runId: `stage-red-cause-hands-${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);
}
