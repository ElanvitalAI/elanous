import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('The union-one-machine L1 pack is GREEN through the real local composition', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-one-machine-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-M5-UNION-ONE-MACHINE-PACK-PROOF', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-M5-UNION-ONE-MACHINE-PACK-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
