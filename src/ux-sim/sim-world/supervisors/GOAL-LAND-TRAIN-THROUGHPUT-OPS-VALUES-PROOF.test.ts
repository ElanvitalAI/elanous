import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runThroughputScene } from './GOAL-LAND-TRAIN-THROUGHPUT-OPS-VALUES-PROOF.js';

test('GOAL-LAND-TRAIN-THROUGHPUT-OPS-VALUES-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ops-'));
  try { await runThroughputScene(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
