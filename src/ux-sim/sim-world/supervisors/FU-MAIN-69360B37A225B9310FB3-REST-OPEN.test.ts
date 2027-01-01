import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { checkGuardedRepair } from './FU-MAIN-69360B37A225B9310FB3-REST-OPEN.js';

test('program starters are kept and the earlier fleet repair decisions remain', () => {
  checkGuardedRepair();
});

test('the supervisors pack runs the registered scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guarded-repair-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-69360B37A225B9310FB3-REST-OPEN', seed: 1, engine: 'legacy', runId: 'guarded-repair', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
