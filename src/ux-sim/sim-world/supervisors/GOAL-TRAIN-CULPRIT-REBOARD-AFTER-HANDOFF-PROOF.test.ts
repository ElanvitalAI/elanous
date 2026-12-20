import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayUpgrade } from './GOAL-TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF-PROOF.js';

test('serve excludes same-head culprits and drops across handoff and crash, then boards a push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reboard-'));
  try { await replayUpgrade(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
