import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const id of ['GOAL-RTCU-RECIPE-DIFF-VIEW-PROOF', 'RTCU-RECIPE-DIFF-VIEW-INITIAL', 'RTCU-RECIPE-DIFF-VIEW-MISSING']) {
  test(id, async () => {
    const root = mkdtempSync(join(tmpdir(), 'recipe-diff-proof-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
        only: id, stateRoot: root, runId: 'recipe-diff-proof', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => ({ id: row.scenario, verdict: row.verdict })))
        .toEqual([{ id, verdict: 'pass' }]);
      expect(result.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
