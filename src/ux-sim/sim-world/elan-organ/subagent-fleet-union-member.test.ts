import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const id of ['GOAL-SUBAGENT-FLEET-UNION-MEMBER-PROOF', 'SUBAGENT-UNION-MEMBER-FAILURE', 'SUBAGENT-UNION-MEMBER-PROMOTION']) {
  test(id, async () => {
    const root = mkdtempSync(join(tmpdir(), 'union-members-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan-organ', only: id, engine: 'graph', seed: 1,
        runId: 'union-proof', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60000);
}
