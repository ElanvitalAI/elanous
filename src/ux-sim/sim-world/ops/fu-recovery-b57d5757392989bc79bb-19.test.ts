import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restartSteward } from './fu-recovery-b57d5757392989bc79bb-19.js';

test('steward-mail resumes once after an interrupted max-wait claim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-restart-'));
  try {
    expect(await restartSteward(root)).toEqual({
      before: '2026-12-21T08:06:17.686Z',
      starts: ['steward-mail condition', 'steward-mail max-wait'],
      after: '2026-12-21T08:31:00.000Z',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
