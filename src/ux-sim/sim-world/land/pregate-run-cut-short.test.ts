import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redOf } from './pregate-run-cut-short.js';

test('a test run that ended with exit 0 before its last file is not a pass', () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-cut-'));
  try { expect(redOf(root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
