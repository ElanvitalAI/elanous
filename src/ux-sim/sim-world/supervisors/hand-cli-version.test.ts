import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/hand-cli-version.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('GOAL-HAND-CLI-VERSION-GATE-AND-SPAWN-KPI-PROOF sim-world conformance', () => {
  for (const seed of [1, 2]) { // 출처: GOAL-HAND-CLI-VERSION-GATE-AND-SPAWN-KPI-PROOF 2-seed sim requirement
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-hand-cli-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'GOAL-HAND-CLI-VERSION-GATE-AND-SPAWN-KPI-PROOF',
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
