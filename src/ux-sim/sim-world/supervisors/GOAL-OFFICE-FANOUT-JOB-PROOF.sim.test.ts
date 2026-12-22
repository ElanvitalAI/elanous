import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const id of ['GOAL-OFFICE-FANOUT-JOB-PROOF', 'OFFICE-FANOUT-HOST-LOSS',
  'OFFICE-FANOUT-STOP-AND-UAC', 'OFFICE-FANOUT-INVALID-INPUT']) {
  test(id, async () => {
    const root = mkdtempSync(join(tmpdir(), 'office-fanout-'));
    try {
      const r = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'graph',
        seed: 1, runId: id, stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(r.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
