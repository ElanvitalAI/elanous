import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

describe('TEST-RUN-DESK-TICK-TIMEOUT', () => {
  test('ops/TEST-RUN-DESK-TICK-TIMEOUT passes across seeds 1..5 in both legacy and graph runners', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'desk-tick-index-'));
    try {
      const res = await runSimKit({ ref: 'ops/TEST-RUN-DESK-TICK-TIMEOUT', cell: 'TEST-RUN-DESK-TICK-TIMEOUT', seeds: [1, 2, 3, 4, 5], engine: 'both', parent, publish: () => null, sourceHead: null });
      expect(res.receipt.why).toEqual([]);
      expect(res.receipt.verdict).toBe('green');
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 120_000);
});
