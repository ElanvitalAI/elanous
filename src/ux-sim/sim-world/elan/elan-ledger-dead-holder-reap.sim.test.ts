import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit, type SimKitRunOptions } from '../../simkit/run.js';

test('reopening an area retires its dead holder and starts a new Elan', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-elan-dead-holder-'));
  try {
    const options: SimKitRunOptions = {
      ref: 'elan/elan-ledger-dead-holder-reap',
      seeds: [1, 2],
      engine: 'both',
      parallel: 1,
      isolate: 'inline',
      parent,
      // This scene starts no listeners. Keep its slot locks inside the test fixture.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    };
    const result = await runSimKit(options);
    expect([result.graphStatus, result.receipt.why, result.receipt.events]).toEqual(['done', [], []]);
    expect(result.receipt.scenes).toEqual(['ELAN-LEDGER-DEAD-HOLDER-REAP']);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
