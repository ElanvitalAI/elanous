import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('supervisors/IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND through the registered SimKit entry', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'registered-immune-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND',
      // 출처: LANDED-TEST-NOT-REGISTERED-SCENE-17 requires five seeds per cell.
      seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND']);
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000); // 출처: existing SimKit receipt tests allow 300s for both engines.
