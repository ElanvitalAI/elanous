import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const ID = 'GOAL-FU-MAIN-ECBCA6F871719A680743-PROOF';
test('version-root proof runs on both engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'version-proof-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: ID, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', ID + '.json'), expectBaseFile: null });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);
