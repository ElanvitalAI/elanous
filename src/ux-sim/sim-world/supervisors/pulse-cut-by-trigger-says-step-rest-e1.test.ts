import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cutBoundaryReady, exercise } from './pulse-cut-by-trigger-says-step-rest-e1.js';

test('cut boundary waits for the synthetic step rather than a missing or unfinished marker', () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-cut-boundary-'));
  try {
    const home = join(root, 'loop-agents', 'guardian');
    mkdirSync(home, { recursive: true });
    const marker = join(home, 'pulse-step.json');
    expect(cutBoundaryReady(root, true)).toBe(false);
    expect(cutBoundaryReady(root, false)).toBe(false);
    writeFileSync(marker, '{');
    expect(cutBoundaryReady(root, true)).toBe(false);
    writeFileSync(marker, '{"pid":123,"step":"starting"}');
    expect(cutBoundaryReady(root, true)).toBe(false);
    writeFileSync(marker, '{"pid":123,"step":"synthetic-step"}');
    expect(cutBoundaryReady(root, true)).toBe(true);
    expect(cutBoundaryReady(root, false)).toBe(false);
    writeFileSync(join(root, 'pulse-finished'), 'finished');
    expect(cutBoundaryReady(root, false)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parallel trigger cuts keep their own single timeout records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-cut-parallel-'));
  try {
    const results = await Promise.all([exercise(join(root, 'one'), true), exercise(join(root, 'two'), true)]);
    for (const result of results) {
      expect(result.stop).toContain('SIGTERM');
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].extra?.step).toBe('synthetic-step');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
