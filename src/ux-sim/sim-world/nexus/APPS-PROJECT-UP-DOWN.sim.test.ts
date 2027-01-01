import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('nexus/APPS-PROJECT-UP-DOWN seeds 1..3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'project-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'nexus', only: 'APPS-PROJECT-UP-DOWN', stateRoot, runId: `project-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
