import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('agy review budget and ACP diagnostics pass on both SimKit engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-agy-review-budget-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'judge/agy-review-budget',
      seeds: [1, 2],
      engine: 'both',
      isolate: 'inline',
      parent,
      // The synthetic ACP client opens no sockets, including on restricted test hosts.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect(graphStatus, JSON.stringify(receipt)).toBe('done');
    expect(receipt.scenes).toEqual(['AGY-REVIEW-BUDGET']);
    expect(receipt.verdict, JSON.stringify(receipt)).toBe('green');
    expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
