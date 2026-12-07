import { test, expect } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('SCHED-LEFTOVER-RETIRE-1129 passes in both SimKit engines', async () => {
  const runDir = await mkdtemp(join(tmpdir(), 'sched-retirement-'));
  const packRoot = new URL('../../worlds/', import.meta.url).pathname;
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      only: 'SCHED-LEFTOVER-RETIRE-1129',
      seed: 1,
      engine: 'both',
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }
});
