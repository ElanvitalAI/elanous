import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'MAP-SHARED-PLACE-IS-THE-SAME-CARD';

test('nexus/MAP-SHARED-PLACE-IS-THE-SAME-CARD is green for seeds 1..3', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'map-shared-place-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'nexus', only: id, stateRoot, runId: `${id}-${seed}`, seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
      expect(summary.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
