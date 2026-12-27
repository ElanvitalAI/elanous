import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C1 — all ten jobs run through the real browser door against a
// browser double, and each check fails when its result is taken away (the scene's ten omit probes).
for (const seed of [1, 2]) test(`C1 ten jobs through the real browser door — each check fails when its result is taken away, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-ten-jobs-c1-'));
  try {
    const result = await runSimWorlds({ worldId: 'browser', only: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C1', stateRoot: root, runId: `seed-${seed}`, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => ({ actual: row.actual, diff: row.diffFirstLine }))).toEqual([{ actual: 'pass', diff: null }, { actual: 'pass', diff: null }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
