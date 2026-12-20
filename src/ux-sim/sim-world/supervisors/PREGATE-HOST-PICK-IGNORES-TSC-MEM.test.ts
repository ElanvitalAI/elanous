import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/PREGATE-HOST-PICK-IGNORES-TSC-MEM.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('PREGATE-HOST-PICK-IGNORES-TSC-MEM sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-pregate-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'PREGATE-HOST-PICK-IGNORES-TSC-MEM',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

});
