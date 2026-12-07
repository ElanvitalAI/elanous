import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRevertGuardPolicy } from '../../self-implement/revert-guard.js';

test('preserves the shipped history depth and rejects a malformed pack', () => {
  expect(loadRevertGuardPolicy()).toEqual({ depth: 50 });
  const dir = mkdtempSync(join(tmpdir(), 'revert-guard-policy-'));
  try {
    const path = join(dir, 'revert-guard.yaml');
    writeFileSync(path, 'version: 1\nrevert_guard:\n  depth: 7\n');
    expect(loadRevertGuardPolicy(path)).toEqual({ depth: 7 });
    writeFileSync(path, 'version: 1\nrevert_guard:\n  depth: 0\n');
    expect(() => loadRevertGuardPolicy(path)).toThrow('revert_guard.depth');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
