import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('version history explains its changes on all proof seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'version-note-scene-'));
  try {
    const observed = [];
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'nexus', only: 'APPS-VERSION-SAYS-WHAT-CHANGED', stateRoot, runId: `version-note-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      observed.push(result.scenarios.map(row => [row.verdict, row.diffFirstLine]));
    }
    expect(observed).toEqual([[ ['pass', null] ], [ ['pass', null] ], [ ['pass', null] ]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
