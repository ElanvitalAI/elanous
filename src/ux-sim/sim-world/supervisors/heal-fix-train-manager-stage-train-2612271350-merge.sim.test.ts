import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

for (const id of ['HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING', 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-INTAKE-BACKOFF']) {
  test(`merged stage train scene ${id} runs through SimKit`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'stage-train-merge-'));
    try {
      const { graphStatus, receipt } = await runSimKit({ ref: `supervisors/${id}`, seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
      expect(graphStatus, JSON.stringify(receipt)).toBe('done');
      expect(receipt.verdict).toBe('green');
      expect(receipt.scenes).toEqual([id]);
      expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    } finally { rmSync(parent, { recursive: true, force: true }); }
  }, 120_000);
}
