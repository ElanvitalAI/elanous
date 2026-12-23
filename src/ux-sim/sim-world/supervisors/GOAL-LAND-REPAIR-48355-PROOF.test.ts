import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the release loop separates direct and alias bundles and preserves ledger mail', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'alias-reply-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const only = 'GOAL-LAND-REPAIR-48355-PROOF';
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(out.rows.filter(row => row.actual !== 'pass')).toEqual([]);
    expect(out.rows.map(row => row.engine)).toEqual(['legacy', 'graph']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
