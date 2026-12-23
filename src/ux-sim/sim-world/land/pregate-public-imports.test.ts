import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASES, redOf } from './pregate-public-imports.js';
for (const name of CASES) test(`pregate public imports: ${name}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-public-'));
  try { expect(redOf(name, root)).toBeNull(); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
