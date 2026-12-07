import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('the Pod planning quota scene reaches green on both engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'sim-pod-planning-quota-'));
  try {
    const run = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'POD-PLANNING-QUOTA',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/pod-planning-quota.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(run.rows.map(row => ({ engine: row.engine, actual: row.actual, verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass', diff: null },
      { engine: 'graph', actual: 'pass', verdict: 'pass', diff: null },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
