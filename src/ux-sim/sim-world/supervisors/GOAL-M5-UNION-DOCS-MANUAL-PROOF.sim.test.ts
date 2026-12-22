import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('Union manual proof is green with two edge scenes', async () => {
  const parent = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'GOAL-M5-UNION-DOCS-MANUAL-PROOF-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-M5-UNION-DOCS-MANUAL-PROOF', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus, JSON.stringify(result.receipt)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-M5-UNION-DOCS-MANUAL-PROOF','GOAL-M5-UNION-DOCS-MANUAL-PROOF-EDGE-STALE-FLAG','GOAL-M5-UNION-DOCS-MANUAL-PROOF-EDGE-DROPPED-ROUTE']);
    expect(result.receipt.totals).toMatchObject({ runs: 6, pass: 6, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
