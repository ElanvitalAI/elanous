import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('HOT-FILE-SPLIT-REGISTRY-6EDB87 split registry keeps registration results for three seeds', async () => {
  const root = mkdtempSync(join(process.cwd(), '.registry-split-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'legacy',
        only: 'HOT-FILE-SPLIT-REGISTRY-6EDB87',
        stateRoot: root,
        runId: `registry-split-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map((row) => row.verdict)).toEqual(['pass']);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
