import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('spot configuration and onboarding scene passes', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'spot-config-proof-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER-REST-REMAINING', seed: 1,
      engine: 'legacy', runDir, packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/scene-spot-slots-of-the-small-server-rest-remaining.json'),
    });
    expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
