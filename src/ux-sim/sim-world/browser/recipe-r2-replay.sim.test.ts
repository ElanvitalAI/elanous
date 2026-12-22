import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`signed browser r2 replay, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'recipe-r2-'));
  try {
    const result = await runSimWorlds({ worldId: 'browser', only: 'BROWSER-RECIPE-R2-MODEL-ZERO-REPLAY',
      engine: 'graph', seed, runId: `recipe-r2-${seed}`, stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
