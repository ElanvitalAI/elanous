import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('alias requests reach the canonical loop voice once, including across restart', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'alias-reply-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const only = 'GOAL-GUARDIAN-MAIL-ALIAS-REPLY-PROOF';
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(out.rows.filter(row => row.actual !== 'pass')).toEqual([]);
    expect(out.rows.map(row => row.engine)).toEqual(['legacy', 'graph']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
