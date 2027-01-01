import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf } from './train-main-fetch.js';
for (const name of CASE_NAMES) test(name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-main-fetch-'));
  try { expect(await redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
