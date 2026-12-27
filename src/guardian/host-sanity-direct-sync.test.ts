import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayDirectSync } from '../ux-sim/sim-world/supervisors/heal-fix-host-check-direct-replay.js';

test.skipIf(process.platform !== 'linux')('a synchronously blocked fleet read leaves the next host and report running', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sanity-direct-sync-'));
  try { await replayDirectSync(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 100000);
