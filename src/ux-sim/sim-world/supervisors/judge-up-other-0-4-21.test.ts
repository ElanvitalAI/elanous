import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('a missing review is refused as other and a same-head review permits signing', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'judge-other-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'JUDGE-UP-OTHER-0-4-21', seed: 1,
      engine: 'both', expectBaseFile: null, expectFile: join(packRoot, 'expect/supervisors/judge-up-other-0-4-21.json'), runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30_000);
