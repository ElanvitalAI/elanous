import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf } from './land-decide-reads-once.js';
for (const name of CASE_NAMES) test(`land decide reads once: ${name}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'decide-once-'));
  try { expect(redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
