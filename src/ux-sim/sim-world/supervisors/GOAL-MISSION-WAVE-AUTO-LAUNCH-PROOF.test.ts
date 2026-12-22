import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchWave } from './GOAL-MISSION-WAVE-AUTO-LAUNCH-PROOF.js';

test.each(['running', 'unreachable', 'failed', 'done', 'throws', 'receiptless', 'receiptless-done'] as const)('mission wave verifies %s at the graph entry point', async status => {
  const root = mkdtempSync(join(tmpdir(), 'mission-wave-'));
  try { await launchWave(root, status); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('pending launches completed before recovery are confirmed once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-wave-recovery-'));
  try { await launchWave(root, 'unreachable', 'done'); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
