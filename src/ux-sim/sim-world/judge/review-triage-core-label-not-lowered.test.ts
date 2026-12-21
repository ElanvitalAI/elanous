import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('judge keeps comment and log core findings blocked on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'judge-core-label-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'judge', packRoot, only: 'REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED',
      seed: 1, engine: 'both', runDir, expectBaseFile: null,
      expectFile: join(packRoot, 'expect/judge/review-triage-core-label-not-lowered.json'),
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict]), JSON.stringify(result.rows)).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60_000);
