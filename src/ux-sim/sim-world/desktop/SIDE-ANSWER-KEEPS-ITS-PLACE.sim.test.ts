import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a side answer added while an answer is written stands below it after a restart', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'side-place-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'SIDE-ANSWER-KEEPS-ITS-PLACE', stateRoot, runId: 'side-place', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/SIDE-ANSWER-KEEPS-ITS-PLACE.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
