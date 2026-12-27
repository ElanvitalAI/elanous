import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('real-road loan scene is registered and passes both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'real-road-loan-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'judge', only: 'REAL-ROAD-LOAN-ENDS-WITH-ITS-VERSION', seed: 1, engine: 'both',
      packRoot: resolve(import.meta.dir, '../../worlds'), expectFile: resolve(import.meta.dir, '../../worlds/expect/judge/real-road-loan-ends-with-its-version.json'), expectBaseFile: null, runDir: root });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`).sort(), JSON.stringify(out.rows)).toEqual(['graph:pass:pass', 'legacy:pass:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
