import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prove } from '../../ux-sim/sim-world/supervisors/GOAL-WORK-CLAIM-FREEZE-AUTO-RELEASE-PROOF.js';

test('WORK-CLAIM-FREEZE-AUTO-RELEASE across DSP process exit, contention and retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claim-freeze-'));
  try { await prove(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
