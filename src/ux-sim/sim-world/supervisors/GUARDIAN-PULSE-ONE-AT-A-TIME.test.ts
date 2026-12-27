import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPECTED_RUNS, fixture, pulseScene } from './GUARDIAN-PULSE-ONE-AT-A-TIME.js';

test('guardian pulse lock and deadline survive the starter', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-pulse-scene-'));
  try {
    const result = await pulseScene(root);
    expect(result).toEqual({ started: true, termEnds: true, skipped: true, untouched: true, youngDoor: true, outerCapped: true, ended: true, recorded: true, guardLoss: true, reportedOnce: true, next: true, runs: EXPECTED_RUNS });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, fixture.testMs);
