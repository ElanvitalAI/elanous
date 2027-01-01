import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('transient refresh failure preserves host facts and both hold decisions through the scene', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'tailnet-preserve-sim-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'TAILNET-ERR-TRANSIENT-PRESERVE', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/TAILNET-ERR-TRANSIENT-PRESERVE.json'), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
