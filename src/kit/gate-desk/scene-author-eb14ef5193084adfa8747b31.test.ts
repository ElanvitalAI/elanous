// SCENE-AUTHOR-EB14EF5193084ADFA8747B31 · 칸 LAND-REPAIR-44197 — the job-run attempt fence is proven at the real runner entry.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { parseJobRunAttempt } from './live.js';

describe('LAND-REPAIR-44197 · parseJobRunAttempt (the `eln job run --attempt` value)', () => {
  test('absent stays unfenced · a positive safe integer passes', () => {
    expect(parseJobRunAttempt(undefined)).toBeUndefined();
    expect(parseJobRunAttempt('1')).toBe(1);
    expect(parseJobRunAttempt('7')).toBe(7);
  });

  test('zero · negative · fractional · empty · non-numeric · unsafe values are refused, never run unfenced', () => {
    for (const bad of ['0', '-1', '1.5', '', 'abc', 'NaN', 'Infinity', '9007199254740993']) {
      expect(() => parseJobRunAttempt(bad), bad).toThrow('Invalid job attempt');
    }
  });
});

describe('LAND-REPAIR-44197 · scene supervisors/GOAL-LAND-REPAIR-44197-PROOF', () => {
  test('the scene is green on both engines', async () => {
    for (const engine of ['graph', 'legacy'] as const) {
      const parent = mkdtempSync(join(tmpdir(), 'land-repair-44197-'));
      try {
        const result = await runSimKit({
          ref: 'supervisors/GOAL-LAND-REPAIR-44197-PROOF', seeds: [1], engine, isolate: 'inline', parent,
          publish: () => null, sourceHead: null,
          isolationDeps: { lockParent: parent, portFree: async () => true },
        });
        expect(result.receipt.verdict, `${engine} ${JSON.stringify(result.receipt)}`).toBe('green');
        expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-44197-PROOF']);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    }
  }, 120_000);
});
