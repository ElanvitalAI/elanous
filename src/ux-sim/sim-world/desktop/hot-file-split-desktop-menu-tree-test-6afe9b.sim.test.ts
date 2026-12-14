import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('HOT-FILE-SPLIT-DESKTOP-MENU-TREE-TEST-6AFE9B split menu-tree tests keep the parser results for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'menu-tree-split-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'desktop',
        seed,
        engine: 'legacy',
        only: 'HOT-FILE-SPLIT-DESKTOP-MENU-TREE-TEST-6AFE9B',
        stateRoot: root,
        runId: `menu-tree-split-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map((row) => row.verdict)).toEqual(['pass']);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
