import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('nexus/MAP-AI-IS-TOLD passes seeds 1..3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'map-ai-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'nexus', only: 'MAP-AI-IS-TOLD', stateRoot, runId: `map-ai-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
