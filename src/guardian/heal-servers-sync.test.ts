import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replaySyncBlock } from '../ux-sim/sim-world/supervisors/heal-fix-host-check-sync-replay.js';

test('a synchronously blocked host check cannot hold the other server report and is killed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-sync-block-'));
  try { await replaySyncBlock(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
