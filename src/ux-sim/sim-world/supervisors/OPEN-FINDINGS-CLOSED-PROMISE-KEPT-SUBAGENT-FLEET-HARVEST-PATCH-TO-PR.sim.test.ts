import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = resolve(import.meta.dir, '../../worlds');
const id = 'OPEN-FINDINGS-CLOSED-PROMISE-KEPT-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR';
for (const seed of [1, 2]) {
  test(`harvest row parity scene, seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'harvest-parity-'));
    try {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: id, seed,
        engine: 'legacy', expectFile: join(root, 'expect/supervisors', `${id}.json`), expectBaseFile: null, runDir });
      expect(result.rows.map(row => ({ actual: row.actual, diff: row.diffFirstLine ?? null }))).toEqual([{ actual: 'pass', diff: null }]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 120_000);
}
