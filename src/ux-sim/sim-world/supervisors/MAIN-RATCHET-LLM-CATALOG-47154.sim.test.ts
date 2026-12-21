import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('The catalog ratchet and routed review contract run through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-catalog-review-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/MAIN-RATCHET-LLM-CATALOG-47154', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      // The synthetic adapters never open sockets.
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    if (result.receipt.verdict !== 'green') throw new Error(JSON.stringify(result.receipt));

    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['MAIN-RATCHET-LLM-CATALOG-47154-ROUTED']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
