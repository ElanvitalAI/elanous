import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('desktop/RESULT-SAYS-ONLY-WHAT-TO-DO: message holds no technical words while forTheBuilder keeps them', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'result-only-what-to-do-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop',
      only: 'RESULT-SAYS-ONLY-WHAT-TO-DO',
      stateRoot,
      runId: 'result-says-only-what-to-do',
      engine: 'legacy',
      seed: 1,
      isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/result-says-only-what-to-do.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
