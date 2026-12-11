import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';

const PACK_ROOT = join(resolve(import.meta.dir, '../../..'), 'src/ux-sim/worlds');
const temps: string[] = [];
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }); });

describe('memory/ELAN-MEMORY-B sim scene', () => {
  for (const seed of [1, 2, 3]) { // 출처: CONTRACT proof_budget.seeds
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-memory-b-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({ world: 'memory', packRoot: PACK_ROOT, only: 'ELAN-MEMORY-B', seed, engine: 'both',
        expectFile: join(PACK_ROOT, 'expect/memory/elan-memory-b.json'), expectBaseFile: null, runDir });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    });
  }
});
