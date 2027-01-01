import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseTabClose } from './fu-recovery-99ab2c6090927b04edab-1252.js';

test('closing a GATE tab only reports a hand failure after a real nonzero exit', () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-gate-tab-'));
  try {
    expect(exerciseTabClose(root, 'GATE')).toEqual({ closed: 0, crashed: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
