import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('front-node tests pass on old-form and Weave graphs in both sim engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'front-nodes-sim-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'self-implement', packRoot, only: 'WEAVE-GRAPH-FRONT-NODES-OBSERVED-TEST-BOTH-FORMS',
      seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/self-implement/weave-graph-front-nodes-observed-test-both-forms.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240_000);
