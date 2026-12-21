import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { replayReclaim } from '../../ux-sim/sim-world/supervisors/GOAL-SPOT-RECLAIM-DETECT-LAG-PROOF.js';

test('lease tick confirms bulk spot reclaim despite unreachable SSH', async () => {
  const root = mkdtempSync(join(process.cwd(), 'reclaim-'));
  try { await replayReclaim(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
