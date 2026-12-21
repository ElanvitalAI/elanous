import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saturatedMeter } from './fu-recovery-67cd20316b0a2508c7ea-12.js';

test('stage meter refreshes last-tick while ordinary HQ slots are full', async () => {
  const root = mkdtempSync(join(tmpdir(), 'meter-admission-'));
  try {
    expect(await saturatedMeter(root)).toEqual({
      starts: ['ordinary-holder', 'stage-meter'], occupied: true, capped: true, launched: true, refreshed: true,
      stamp: { at: '2026-12-21T07:30:00.000Z', metrics: 1 },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
