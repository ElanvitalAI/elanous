import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseLegacy } from './fu-edge-ops-values-ledger-doors.js';

test('legacy schema migrates signed and retains set unset history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-legacy-'));
  try { await exerciseLegacy(root); } finally { rmSync(root, { recursive: true, force: true }); }
});
