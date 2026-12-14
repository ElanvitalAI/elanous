import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const cell = 'HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1';

for (const seed of [1, 2, 3]) {
  test(`supervisors pack: ${cell} green (seed ${seed})`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'kit-node-split-'));
    const worlds = resolve(import.meta.dir, '../../worlds');
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'supervisors', seed, engine: 'graph', only: cell, runDir,
        packRoot: worlds,
        expectFile: join(worlds, 'expect', 'supervisors', 'hot-file-split-kit-node-kinds-cb01f1.json'),
        expectBaseFile: null,
      });
      expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: cell })]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
}
