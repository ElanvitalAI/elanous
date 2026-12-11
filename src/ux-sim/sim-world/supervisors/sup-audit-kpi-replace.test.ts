import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/sup-audit-kpi-replace.json');

const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });

describe('SUP-AUDIT-KPI-REPLACE sim-world', () => {
  for (const seed of [1, 2, 3]) { // 출처: prescription-to-owner-kpi.test.ts seeds 1-3 (the sibling RCA-1211 scene)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-sup-audit-kpi-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: PACK_ROOT, only: 'SUP-AUDIT-KPI-REPLACE', seed, engine: 'both', expectFile: SHARD_EXPECT, expectBaseFile: null, runDir });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}${r.verdict === 'pass' ? '' : ` ${JSON.stringify(r)}`}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    });
  }
});
