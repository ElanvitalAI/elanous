import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { fixture } from './COORD-REQUEST-UNUSABLE-LIST-ASKS-AGAIN.js';

test('COORD-REQUEST-UNUSABLE-LIST-ASKS-AGAIN passes through both supervisors engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'coord-request-'));
  const only = 'COORD-REQUEST-UNUSABLE-LIST-ASKS-AGAIN';
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, engine: 'both', seed: fixture.seed, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(rows.map(r => [r.engine, r.actual, r.verdict]), JSON.stringify(rows)).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
