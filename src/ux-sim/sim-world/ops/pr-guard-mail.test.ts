import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('PR guard alerts stay in the test universe on both SimKit engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-pr-guard-mail-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'ops',
      packRoot,
      only: 'TEST-UNIVERSE-GUARD-MAIL-LEAK',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/ops/pr-guard-mail.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 40_000);
