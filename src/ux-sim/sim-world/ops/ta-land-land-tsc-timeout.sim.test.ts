import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedLandingChecks, replayLandingChecks } from './ta-land-land-tsc-timeout.js';

test('landing preflight waits for capacity, retries a timeout, and preserves a measured type error', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-tsc-sim-'));
  try {
    expect(replayLandingChecks(root)).toEqual(expectedLandingChecks);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
