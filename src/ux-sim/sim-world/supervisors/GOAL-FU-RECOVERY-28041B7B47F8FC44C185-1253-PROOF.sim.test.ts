import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

// Resolve each pack independently so a direct module import cannot hide a broken registration.
test.each([
  ['ops/FU-RECOVERY-28041B7B47F8FC44C185-1253', 'FU-RECOVERY-28041B7B47F8FC44C185-1253'],
  ['supervisors/GOAL-FU-RECOVERY-28041B7B47F8FC44C185-1253-PROOF', 'GOAL-FU-RECOVERY-28041B7B47F8FC44C185-1253-PROOF'],
])('SimKit runs %s through the registered pack', async (ref, scene) => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-recovery-2804-intake-'));
  try {
    const { receipt } = await runSimKit({
      ref,
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(receipt.scenes).toEqual([scene]);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
