import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('release restart skip preserves publication and active HQ rail ordering', async () => {
  const stateRoot = mkdtempSync(join('/tmp', 'sim-release-skip-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      only: 'RELEASE-GRAPH-SKIP-RUNS-SUCCESSOR-EARLY',
      seed: 1,
      engine: 'graph',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
      runId: 'test-release-skip',
    });
    expect(summary.scenarios).toEqual([expect.objectContaining({ verdict: 'pass' })]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
