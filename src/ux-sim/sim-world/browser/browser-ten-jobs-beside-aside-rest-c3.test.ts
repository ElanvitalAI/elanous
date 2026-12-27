import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`both C3 browser behaviors, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-c3-merge-'));
  try {
    const result = await runSimWorlds({ worldId: 'browser', only: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C3', stateRoot: root, runId: `seed-${seed}`, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => ({ actual: row.actual, diff: row.diffFirstLine }))).toEqual([{ actual: 'pass', diff: null }, { actual: 'pass', diff: null }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
