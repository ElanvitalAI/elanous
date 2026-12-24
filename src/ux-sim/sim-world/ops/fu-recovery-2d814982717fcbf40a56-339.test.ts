import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRefusal } from './fu-recovery-2d814982717fcbf40a56-339.js';

test('repair diff refusal includes the Git reason when histories have no merge base', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-refusal-'));
  try {
    const result = runRefusal(root);
    expect(result.status).toBe(1);
    expect(result.message).toMatch(/fatal: .*no merge base/i);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
