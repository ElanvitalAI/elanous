import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('GOAL-RATCHET-PREFLIGHT-RAW-EVIDENCE-PROOF puts the failing test raw on the refused row', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-ratchet-raw-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'land',
      packRoot,
      only: 'GOAL-RATCHET-PREFLIGHT-RAW-EVIDENCE-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/land/GOAL-RATCHET-PREFLIGHT-RAW-EVIDENCE-PROOF.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
