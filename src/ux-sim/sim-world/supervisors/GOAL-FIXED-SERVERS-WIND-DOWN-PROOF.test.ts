import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mismatchSummary } from './goal-case-repair-ba485038-20557-1-proof.js';

test('deep mismatch identifies the wind-down check and both values in the kernel summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wind-down-diagnostic-'));
  try {
    const row = await mismatchSummary(root);
    expect(row?.actual).toBe('fail');
    expect(row?.diffFirstLine).toContain('early');
    expect(row?.diffFirstLine).toContain('expected-server');
    expect(row?.diffFirstLine).toContain('observed-server');
    expect(row?.diffFirstLine).not.toContain('\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
