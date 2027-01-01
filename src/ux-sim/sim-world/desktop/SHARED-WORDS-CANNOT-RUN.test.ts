import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('What a shared picture says cannot run anything', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'shared-words-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'SHARED-WORDS-CANNOT-RUN', stateRoot, runId: 'shared-words', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/SHARED-WORDS-CANNOT-RUN.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
