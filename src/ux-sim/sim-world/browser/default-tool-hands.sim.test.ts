import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const cell = 'BROWSER-DEFAULT-TOOL-HANDS-LIVE';
for (const seed of [1, 2]) for (const repetition of [1, 2]) {
  test(`${cell} seed ${seed} repetition ${repetition}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'browser-hands-'));
    try {
      for (const suffix of ['', '-UNKNOWN-HOST', '-SCHEMA-DRIFT']) {
        const result = await runSimWorldPackInProcess({
          world: 'browser', seed, engine: 'graph', only: cell + suffix,
          runDir, packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
          expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/default-tool-hands.json'),
        });
        expect(result.rows.map(row => [row.actual, row.verdict, row.diffFirstLine]))
          .toEqual([['pass', 'pass', null]]);
      }
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 60000);
}
