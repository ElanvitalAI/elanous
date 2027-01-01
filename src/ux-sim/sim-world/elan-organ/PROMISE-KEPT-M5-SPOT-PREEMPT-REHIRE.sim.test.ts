import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`PROMISE-KEPT-M5-SPOT-PREEMPT-REHIRE seed=${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'promise-kept-m5-spot-rehire-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan-organ', only: 'PROMISE-KEPT-M5-SPOT-PREEMPT-REHIRE', engine: 'both', seed,
        runId: `promise-kept-m5-spot-rehire-${seed}`, stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
