import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('M5 union requires five members across two hosts', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'M5-UNION-LIVE-RUN-5X2-'));
  try {
    const result = await runSimKit({
      ref: 'elan-organ/M5-UNION-LIVE-RUN-5X2', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.graphStatus, JSON.stringify(result.receipt)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['M5-UNION-LIVE-RUN-5X2']);
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
    expect(result.receiptPath).not.toBeNull();
    expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8'))).toEqual(result.receipt);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
