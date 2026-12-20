import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/prescription-to-owner-kpi.json');

const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });

describe('PRESCRIPTION-TO-OWNER-KPI sim-world', () => {
  for (const seed of [1, 2, 3]) { // 출처: elan-contract.sim.test.ts seeds 1-3 (the sibling Elan contract scenes)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-rx-owner-kpi-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: PACK_ROOT, only: 'PRESCRIPTION-TO-OWNER-KPI', seed, engine: 'both', expectFile: SHARD_EXPECT, expectBaseFile: null, runDir });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}${r.verdict === 'pass' ? '' : ` ${JSON.stringify(r)}`}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    }, 30_000); // Pregate #48472 measured 10–12 s per seed across both engines.
  }
});
