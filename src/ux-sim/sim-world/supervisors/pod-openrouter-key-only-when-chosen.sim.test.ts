import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`POD-OPENROUTER-KEY-ONLY-WHEN-CHOSEN seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-pod-key-'));
    try {
      const report = await runSimWorlds({ worldId: 'supervisors', only: 'POD-OPENROUTER-KEY-ONLY-WHEN-CHOSEN', engine: 'both', seed,
        stateRoot: root, runId: `pod-key-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(report.scenarios).toHaveLength(2);
      expect(report.scenarios.map(row => row.actual)).toEqual(['pass', 'pass']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
}
