import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf, rowRed } from './slot-full-short-bench.js';
for (const row of ['E1-MEMORY', 'E1-UNSAID', 'U1'] as const) test(`slot full row: ${row}`, async () => {
  expect(await rowRed(row)).toBeNull();
}, 60_000);
for (const name of CASE_NAMES) test(`slot full short bench: ${name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'slot-bench-'));
  try { expect(await redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
