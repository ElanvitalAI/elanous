import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { extractSection5URows } from '../ops/hetero-scenarios-sa-sk.js';

test('§5-U points to one evidence table outside the umbrella RFC', () => {
  const docs = resolve(import.meta.dir, '../../../../docs/conductor');
  const umbrella = readFileSync(join(docs, 'WORKER-UNIFY.md'), 'utf8');
  expect(umbrella).toContain('](WORKER-UNIFY-SCENARIOS.md)');
  expect(extractSection5URows(umbrella)).toEqual([]);
  const rows = extractSection5URows(readFileSync(join(docs, 'WORKER-UNIFY-SCENARIOS.md'), 'utf8'));
  expect(rows.map(row => row.id)).toEqual([
    'S-A', 'S-B', 'S-C', 'S-D', 'S-E', 'S-F', 'S-G', 'S-H', 'S-I', 'S-J', 'S-K', 'S-L',
    'H-1', 'H-2', 'H-3', 'H-4', 'H-5', 'H-6',
  ]);
});

test('the staged matrix passes and the exited child stays terminal after registry restart', async () => {
  const only = 'GOAL-HOT-FILE-SPLIT-WORKER-UNIFY-768D93-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'worker-unify-scenarios-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only, seed: 1, engine: 'both', packRoot, runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort())
      .toEqual(['graph:pass:pass', 'legacy:pass:pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
