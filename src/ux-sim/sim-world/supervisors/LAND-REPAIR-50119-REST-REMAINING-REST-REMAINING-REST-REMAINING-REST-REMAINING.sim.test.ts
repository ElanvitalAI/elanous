import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('new remaining scene preserves prior PR 50119 proof on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-50119-rest-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING', seeds: [1],
      engine: 'both', isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000);
