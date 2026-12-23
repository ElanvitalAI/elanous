import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'bun:test';
import { scheduledRunsScene } from './GOAL-SCHEDULED-RUNS-ON-PREVIOUS-PROOF.js';

for (const edge of ['moved', 'switch-off', 'previous-gone', 'fixed-build', 'unreadable-ledger'] as const) test('scheduled runs: ' + edge, async () => {
  const root = mkdtempSync(join(tmpdir(), 'scheduled-runs-'));
  try { await scheduledRunsScene(root, edge); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
