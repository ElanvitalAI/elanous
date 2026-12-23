import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf } from './train-manager-act-stuck.js';
for (const name of CASE_NAMES) test(`train manager act: ${name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'manager-act-stuck-'));
  try { expect(await redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
