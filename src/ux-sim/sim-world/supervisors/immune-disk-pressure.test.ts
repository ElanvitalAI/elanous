import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const only of ['GOAL-IMMUNE-DISK-PRESSURE-ANTIGEN-PROOF', 'IMMUNE-DISK-PROBE-LOSS', 'IMMUNE-DISK-CONCURRENT']) {
  test(only, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'disk-pressure-'));
    const packRoot = resolve(import.meta.dir, '../../worlds');
    try {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
        expectFile: join(packRoot, 'expect/supervisors/immune-disk-pressure.json'), expectBaseFile: null,
      });
      expect(out.rows.map(r => [r.engine, r.actual, r.verdict, r.diffFirstLine])).toEqual([
        ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 60000);
}
