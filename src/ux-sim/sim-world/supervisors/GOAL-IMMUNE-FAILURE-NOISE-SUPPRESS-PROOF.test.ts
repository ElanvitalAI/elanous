import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const suffix of ['', '-REPEAT', '-MIXED']) {
  const only = 'GOAL-IMMUNE-FAILURE-NOISE-SUPPRESS-PROOF' + suffix;
  test(only, async () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-noise-'));
    try {
      const run = await runSimWorlds({ worldId: 'supervisors', only, engine: 'graph', seed: 1,
        runId: 'immune-noise', stateRoot: root, isolate: 'inline', expectBaseFile: null });
      expect(run.scenarios).toHaveLength(1);
      expect(run.scenarios[0]).toMatchObject({ actual: 'pass', verdict: 'pass', diffFirstLine: null });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 90_000);
}
