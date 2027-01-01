import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('nexus/APPS-KIND-DECLARED loads, lists and renders four app kinds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'app-kinds-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'nexus', only: 'APPS-KIND-DECLARED', stateRoot, runId: `app-kinds-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
