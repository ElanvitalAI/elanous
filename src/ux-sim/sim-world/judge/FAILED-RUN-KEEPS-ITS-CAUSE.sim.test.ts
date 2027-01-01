import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
const worlds = resolve(import.meta.dir, '../../worlds');
for (const seed of [1, 2]) test(`FAILED-RUN-KEEPS-ITS-CAUSE seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'failed-cause-test-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'judge', packRoot: worlds, only: 'FAILED-RUN-KEEPS-ITS-CAUSE', seed, engine: 'both', expectFile: join(worlds, 'expect/judge/FAILED-RUN-KEEPS-ITS-CAUSE.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(r => ({ engine: r.engine, actual: r.actual, verdict: r.verdict, diff: r.diffFirstLine }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass', diff: null }, { engine: 'graph', actual: 'pass', verdict: 'pass', diff: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
