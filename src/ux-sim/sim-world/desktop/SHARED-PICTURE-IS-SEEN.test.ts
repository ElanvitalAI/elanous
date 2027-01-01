import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('A picture shared without words is seen by the model when the question comes', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'shared-picture-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'SHARED-PICTURE-IS-SEEN', stateRoot, runId: 'shared-picture', engine: 'both', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/SHARED-PICTURE-IS-SEEN.json'),
    });
    // Once on each road, in one process: the second play must see the picture as well.
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);
