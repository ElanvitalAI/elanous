import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const SCENES = [
  'GOAL-FU-RECOVERY-5F7CCDDDA4BBF4959565-223-PROOF',
  'WATCH-MAIL-FAILURE-IS-NOT-A-DEAD-WATCH',
] as const;

for (const scene of SCENES) {
  test(`supervisors/${scene} through the registered SimKit entry (5 seeds, both engines)`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'registered-sc125-'));
    try {
      const result = await runSimKit({
        ref: `supervisors/${scene}`,
        seeds: [1, 2, 3, 4, 5],
        engine: 'both',
        isolate: 'inline',
        parent,
        isolationDeps: { lockParent: parent, portFree: async () => true },
        publish: () => null,
        sourceHead: null,
      });
      expect(result.receipt.why).toEqual([]);
      expect(result.receipt.verdict).toBe('green');
      expect(result.receipt.scenes).toEqual([scene]);
      expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 300_000);
}
