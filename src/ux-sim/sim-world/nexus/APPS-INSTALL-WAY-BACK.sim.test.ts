import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('nexus/APPS-INSTALL-WAY-BACK seeds 1..3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'way-back-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'nexus', only: 'APPS-INSTALL-WAY-BACK', stateRoot, runId: `way-back-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120000);
