import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retryRecovery } from './fu-recovery-88a555ec89ff0fe891f5-1247.js';

test('recovery reauthoring keeps the inbox diagnostic on the second capsule', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-retry-'));
  try {
    expect(await retryRecovery(root)).toEqual({ host: 'second', pr: 42 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
