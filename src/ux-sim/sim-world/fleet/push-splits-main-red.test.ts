import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf } from './push-splits-main-red.js';
for (const name of CASE_NAMES) test(name, () => {
  const root = mkdtempSync(join(tmpdir(), 'push-main-red-'));
  try { expect(redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
