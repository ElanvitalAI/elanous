import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const only of ['GOAL-PREGATE-HOST-DOTNET-CAPABILITY-PROOF', 'GOAL-LAND-REPAIR-48430-PROOF']) {
  test(only, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'pregate-dotnet-'));
    try {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT,
        only, seed: 1, engine: 'graph', runDir, expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors', only + '.json') });
      expect(result.rows.map(r => [r.actual, r.verdict, r.diffFirstLine])).toEqual([['pass', 'pass', null]]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 60_000);
}
