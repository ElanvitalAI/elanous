import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the self-review CLI hot-split scene passes in both SimKit engines', async () => {
  const stateRoot = mkdtempSync(join('/tmp', 'sim-self-review-cli-hot-split-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      only: 'HOT-FILE-SPLIT-SELF-REVIEW-CLI-6B9813',
      seed: 1,
      engine: 'both',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
      runId: 'test-self-review-cli-hot-split',
    });
    expect(summary.scenarios).toHaveLength(2);
    expect(summary.scenarios.map(scene => scene.verdict)).toEqual(['pass', 'pass']);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
