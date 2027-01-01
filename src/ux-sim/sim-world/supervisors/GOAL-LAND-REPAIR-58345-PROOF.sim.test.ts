import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { runSimKit } from '../../simkit/run.js';

test('PR #58345 repair proof runs on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-58345-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-58345-PROOF',
      seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-58345-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 240_000);

test('PR #58345 repair proof runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-58345-simkit-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-58345-PROOF', seeds: [1], engine: 'legacy',
      isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-58345-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
