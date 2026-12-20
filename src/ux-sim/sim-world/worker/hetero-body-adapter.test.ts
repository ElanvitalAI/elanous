import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('HETERO-M2-BODY-ADAPTER-4 proves dispatch, review verdicts and child failure receipts', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-hetero-body-adapter-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'worker',
      packRoot: resolve(import.meta.dir, '../../worlds'),
      expectFile: resolve(import.meta.dir, '../../worlds/expect/worker/hetero-body-adapter.json'),
      only: 'HETERO-M2-BODY-ADAPTER-4',
      seed: 1,
      engine: 'both',
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(({ engine, actual, verdict, diffFirstLine }) => ({ engine, actual, verdict, diffFirstLine }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass', diffFirstLine: null },
      { engine: 'graph', actual: 'pass', verdict: 'pass', diffFirstLine: null },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
// Source: HETERO-BODY-DOOR-GROK-SUBAGENT — the pack now drives five doors (subagent added) through the real handler; on msb1 under
// load it runs past bun's 5000 ms default, so the test names its own ceiling like the other in-process sim pack tests.
}, 120_000);
