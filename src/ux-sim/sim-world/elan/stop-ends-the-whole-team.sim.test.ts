import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const only of ['TEAM-HAS-ONE-LINE-IN-THE-CHAT', 'STOP-ENDS-THE-WHOLE-TEAM', 'STOP-ENDS-THE-ELANS-OF-AN-ORGAN']) for (const seed of [1, 2, 3, 4, 5]) {
  test(`${only} seed=${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'stop-team-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan', only, seed, engine: 'both', stateRoot, expectBaseFile: null, runId: `stop-${seed}`, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
}
