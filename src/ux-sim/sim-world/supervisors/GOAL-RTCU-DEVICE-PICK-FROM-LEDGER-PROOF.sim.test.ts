import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('RTCU ledger tag changes run through the real supervisors pack entry', async () => {
  const only = 'GOAL-RTCU-DEVICE-PICK-FROM-LEDGER-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'rtcu-pick-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only, seed: 1, engine: 'both', packRoot, runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort())
      .toEqual(['graph:pass:pass', 'legacy:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('RTCU ledger selection and two-device card hold for seeds 2 and 3', async () => {
  const only = 'GOAL-RTCU-DEVICE-PICK-FROM-LEDGER-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  for (const seed of [2, 3]) {
    const runDir = mkdtempSync(join(tmpdir(), 'rtcu-pick-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: 'supervisors', only, seed, engine: 'both', packRoot, runDir,
        expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
      });
      expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort())
        .toEqual(['graph:pass:pass', 'legacy:pass:pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
});
