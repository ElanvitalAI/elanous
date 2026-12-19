import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(REPO, 'src/ux-sim/worlds/expect/supervisors/guardian-director-priority.json');

describe('SIM-WORLD shard: supervisors/guardian-director-priority', () => {
  test('seed 1 passes on legacy and graph engines', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-guardian-director-priority-s1-'));
    try {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot: PACK_ROOT, only: 'GUARDIAN-DIRECTOR-PRIORITY', seed: 1, engine: 'both',
        expectFile: SHARD_EXPECT, expectBaseFile: null, runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
});
