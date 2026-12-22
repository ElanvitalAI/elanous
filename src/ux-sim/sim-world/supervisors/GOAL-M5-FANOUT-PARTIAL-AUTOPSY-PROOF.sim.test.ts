import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('Partial fanout failure produces exactly one real autopsy row', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fanout-autopsy-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
