import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('internal recipe publish/install and two edge scenes run through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'recipe-market-proof-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-BROWSER-RECIPE-MARKET-PUBLISH-PROOF', seeds: [1],
      engine: 'both', isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.scenes).toHaveLength(3);
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
