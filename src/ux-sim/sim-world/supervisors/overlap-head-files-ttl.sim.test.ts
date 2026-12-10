import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const PACK_ROOT = join(resolve(import.meta.dir, '../../../..'), 'src/ux-sim/worlds');

describe('SUP-OVERLAP-HEAD-FILES-TTL', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} through legacy and graph runners`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-overlap-head-ttl-${seed}-`));
      try {
        const out = await runSimWorldPackInProcess({
          world: 'supervisors', packRoot: PACK_ROOT, only: 'SUP-OVERLAP-HEAD-FILES-TTL', seed,
          engine: 'both', expectFile: join(PACK_ROOT, 'expect/supervisors/overlap-head-files-ttl.json'),
          expectBaseFile: null, runDir,
        });
        expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
          'legacy:pass:pass', 'graph:pass:pass',
        ]);
      } finally { rmSync(runDir, { recursive: true, force: true }); }
    });
  }
});
