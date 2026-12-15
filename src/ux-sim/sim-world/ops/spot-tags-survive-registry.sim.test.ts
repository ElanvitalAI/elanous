import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

describe('TEST-RUN-DESK-ZERO-RUN', () => {
  test('ops/TEST-RUN-DESK-ZERO-RUN passes across seeds 1..5 in both legacy and graph runners', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'desk-zero-run-'));
    try {
      const res = await runSimKit({
        ref: 'ops/TEST-RUN-DESK-ZERO-RUN',
        cell: 'TEST-RUN-DESK-ZERO-RUN',
        seeds: [1, 2, 3, 4, 5],
        engine: 'both',
        parent,
        publish: () => null,
        sourceHead: null,
      });
      expect(res.receipt.why).toEqual([]);
      expect(res.receipt.verdict).toBe('green');
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 60_000);
});
