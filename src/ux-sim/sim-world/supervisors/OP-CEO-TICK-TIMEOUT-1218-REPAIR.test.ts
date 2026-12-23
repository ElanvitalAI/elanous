import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('repair scene is registered and green in both engines for seeds 1 through 5', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-tick-repair-sim-'));
  try {
    for (let seed = 1; seed <= 5; seed++) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: 'OP-CEO-TICK-TIMEOUT-1218-REPAIR',
        stateRoot: root, runId: `repair-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
