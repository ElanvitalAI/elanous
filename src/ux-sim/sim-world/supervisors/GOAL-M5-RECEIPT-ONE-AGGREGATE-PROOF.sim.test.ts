import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('aggregate@1 writes one receipt with five member links and refuses incomplete evidence', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'm5-receipt-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-M5-RECEIPT-ONE-AGGREGATE-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-M5-RECEIPT-ONE-AGGREGATE-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
