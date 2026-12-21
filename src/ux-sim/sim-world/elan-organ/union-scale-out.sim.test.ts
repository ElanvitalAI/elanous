import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('M5 union scale-out passes five graph scenes on both seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-scale-out-'));
  try {
    const result = await runSimKit({
      ref: 'elan-organ/union-scale-out', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus, JSON.stringify(result.receipt)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toHaveLength(5);
    expect(result.receipt.totals).toMatchObject({ runs: 10, pass: 10, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
