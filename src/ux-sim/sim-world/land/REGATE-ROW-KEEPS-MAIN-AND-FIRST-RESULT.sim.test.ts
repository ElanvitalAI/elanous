import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('land/REGATE-ROW-KEEPS-MAIN-AND-FIRST-RESULT', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'regate-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'land', seed: 1, engine: 'both', only: 'REGATE-ROW-KEEPS-MAIN-AND-FIRST-RESULT', stateRoot, runId: 'regate-scene', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
