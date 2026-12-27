import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const seed of [1, 2]) test(`partial clone seed ${seed}`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'missing-commit-sim-'));
  const root = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: 'MISSING-COMMIT-ANSWERS-AT-ONCE', seed,
      engine: 'both', expectFile: join(root, 'expect/supervisors/MISSING-COMMIT-ANSWERS-AT-ONCE.json'), expectBaseFile: null, runDir: dir });
    expect(out.rows.map(r => [r.actual, r.verdict, r.diffFirstLine])).toEqual([['pass', 'pass', null], ['pass', 'pass', null]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);
