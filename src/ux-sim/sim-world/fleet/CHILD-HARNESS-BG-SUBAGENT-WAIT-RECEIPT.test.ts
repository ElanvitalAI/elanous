import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('registered fleet receipt distinguishes early return from collection on both engines', async () => {
  const only = 'CHILD-HARNESS-BG-SUBAGENT-WAIT-RECEIPT';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'capsule-wait-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'fleet', only, seed: 1, engine: 'both', packRoot, runDir,
      expectFile: join(packRoot, 'expect/fleet', 'child-harness-bg-subagent-wait.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean)).sort())
      .toEqual([['graph', 'pass', 'pass'], ['legacy', 'pass', 'pass']]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
