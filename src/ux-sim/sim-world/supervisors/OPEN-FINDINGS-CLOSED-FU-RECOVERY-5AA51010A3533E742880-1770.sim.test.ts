import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const SCENARIO_ID = 'OPEN-FINDINGS-CLOSED-FU-RECOVERY-5AA51010A3533E742880-1770';

for (const seed of [1, 2]) {
  test(`supervisors/${SCENARIO_ID} passes across both engines (seed ${seed})`, async () => {
    const root = mkdtempSync(join(tmpdir(), `open-findings-5aa51010-s${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: SCENARIO_ID,
        stateRoot: root,
        runId: `open-findings-5aa51010-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null],
        ['graph', 'pass', null],
      ]);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);
}
