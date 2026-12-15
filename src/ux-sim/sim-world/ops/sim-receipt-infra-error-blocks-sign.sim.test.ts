import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

describe('SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN', () => {
  test('JB-SIM-GREEN measures a passing receipt in both runners', async () => {
    // Run from the host so SimKit does not try to start a second OS sandbox inside a scene.
    const parent = mkdtempSync(join(tmpdir(), 'sim-judge-green-'));
    try {
      const { receipt } = await runSimKit({
        ref: 'supervisors/JB-SIM-GREEN',
        seeds: [1],
        engine: 'both',
        parent,
        sourceHead: null,
      });
      expect(receipt.why).toEqual([]);
      expect(receipt.verdict).toBe('green');
      expect(receipt.runs.map((r) => [r.seed, r.verdicts.legacy, r.verdicts.graph])).toEqual([[1, 'pass', 'pass']]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 30_000);

  test('ops/SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN passes across seeds 1..5 in both legacy and graph runners', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'sim-receipt-infra-sign-'));
    try {
      const res = await runSimKit({
        ref: 'ops/SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN',
        cell: 'SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN',
        seeds: [1, 2, 3, 4, 5],
        engine: 'both',
        parent,
        publish: () => null,
        sourceHead: null,
      });
      expect(res.receipt.why).toEqual([]);
      expect(res.receipt.verdict).toBe('green');
      expect(res.receipt.runs.map((r) => [r.seed, r.verdicts.legacy, r.verdicts.graph])).toEqual([
        [1, 'pass', 'pass'],
        [2, 'pass', 'pass'],
        [3, 'pass', 'pass'],
        [4, 'pass', 'pass'],
        [5, 'pass', 'pass'],
      ]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 30_000);
});
