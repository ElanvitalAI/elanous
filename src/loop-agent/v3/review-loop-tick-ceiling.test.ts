import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReviewCeilingTick } from '../../ux-sim/sim-world/supervisors/review-loop-tick-ceiling.js';

test.each([
  { slots: 8, expected: 8 },
  { slots: 8, recovery: true, expected: 8 },
  { slots: 10, expected: 8 },
  { slots: 8, knob: 5, expected: 5 },
  { slots: 20, waits: 20, knob: 100, expected: 16 },
  { slots: 8, knob: -5, expected: 1 },
  { slots: 2, knob: 5, expected: 2 },
  { slots: 20, waits: 20, phase: 'ACCEL' as const, expected: 12 },
  { slots: 20, waits: 20, phase: 'MAINT' as const, expected: 4 },
  { slots: 8, waits: 3, slowAuthor: true, completed: 1, expected: 1, expectedActions: 2 },
])('review tick ceiling %j', async ({ expected, expectedActions, ...options }) => {
  const root = mkdtempSync(join(tmpdir(), 'review-tick-ceiling-'));
  try {
    const tick = await runReviewCeilingTick(root, options);
    expect(tick.started).toBe(expected);
    expect(tick.acted).toBe(expectedActions ?? expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
