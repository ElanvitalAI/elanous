import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('capsule waits for outstanding work and hands off the finished receipt once', async () => {
  const only = 'CHILD-HARNESS-BG-SUBAGENT-WAIT-3';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'capsule-wait-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, seed: 1, engine: 'both', packRoot, runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean)).sort())
      .toEqual([['graph', 'pass', 'pass'], ['legacy', 'pass', 'pass']]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
