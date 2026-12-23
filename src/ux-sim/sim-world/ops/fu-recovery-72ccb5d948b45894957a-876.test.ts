import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retryRecovery } from './fu-recovery-72ccb5d948b45894957a-876.js';

test('recovery retry retains the inbox diagnostic through placement and open PR harvest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-retry-'));
  try { await retryRecovery(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 45_000);
