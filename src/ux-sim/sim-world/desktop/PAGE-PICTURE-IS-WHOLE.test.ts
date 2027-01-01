import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('A photo asked into a page is there whole, and a page without its photo says so', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'page-picture-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'PAGE-PICTURE-IS-WHOLE', stateRoot, runId: 'page-picture', engine: 'both', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/PAGE-PICTURE-IS-WHOLE.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
