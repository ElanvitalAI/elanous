import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('train and default checkout reviews launch without inherited GH_REPO', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'review-checkout-pack-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'FU-MAIN-8EE5842256D7B602F050-REST-REMAINING', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', 'FU-MAIN-8EE5842256D7B602F050-REST-REMAINING.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
