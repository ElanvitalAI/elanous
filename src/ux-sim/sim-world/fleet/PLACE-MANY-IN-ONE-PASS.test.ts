import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASE_NAMES, redOf } from './PLACE-MANY-IN-ONE-PASS.js';

for (const name of CASE_NAMES) test(`many launches in one pass: ${name}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'place-many-'));
  try { mkdirSync(join(root, name)); expect(redOf(name, join(root, name))).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
