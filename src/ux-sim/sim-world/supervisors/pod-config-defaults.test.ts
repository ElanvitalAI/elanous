import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('CFG-DEFAULT-HARNESS-GATES-5 preserves defaults and the budget decision on both engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'pod-config-defaults-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'CFG-DEFAULT-HARNESS-GATES-5',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/pod-config-defaults.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
