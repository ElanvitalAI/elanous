import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('green intake admits exact and carried OP core waivers, not changed diffs or other PRs', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'round-cap-waiver-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'guardian/ROUND-CAP-IGNORES-OP-WAIVER',
      seeds: [1, 2, 3],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(receipt.why).toEqual([]);
    expect(receipt.scenes).toEqual(['ROUND-CAP-IGNORES-OP-WAIVER']);
    expect(receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
