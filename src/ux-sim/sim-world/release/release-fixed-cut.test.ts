import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('release graph publishes from the recorded cut while main advances and rejects a divergent release ref', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'release-fixed-cut-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      runId: 'test-release-fixed-cut',
      only: 'RELEASE-NO-FREEZE-GUARD-5',
      seed: 1,
      engine: 'graph',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(summary.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
