import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimKit } from '../../simkit/run.js';

test('assignment brains enforce review independence on both SimKit engines', async () => {
  // Mission TMPDIR can be under the production state tree, where test ledger writes are refused.
  const parent = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), '.sim-author-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'judge/GOAL-AUTHOR-BRAIN-FROM-LEASE-PROOF',
      seeds: [1, 2],
      engine: 'both',
      isolate: 'inline',
      parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect(graphStatus, JSON.stringify(receipt)).toBe('done');
    expect(receipt.scenes).toEqual(['GOAL-AUTHOR-BRAIN-FROM-LEASE-PROOF']);
    expect(receipt.verdict, JSON.stringify(receipt)).toBe('green');
    expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
