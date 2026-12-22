import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveWatchVitals } from './immune-watch-vitals.js';

test('GOAL-IMMUNE-WATCH-VITALS-7-LIVE-PROOF: real WATCH cycle publishes evidence and recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-vitals-'));
  try { await proveWatchVitals(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
