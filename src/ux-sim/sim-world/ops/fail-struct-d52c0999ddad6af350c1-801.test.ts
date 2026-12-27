import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveFailStruct801 } from './fail-struct-d52c0999ddad6af350c1-801.js';

test('the same regression scene fails when repair stays disabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fail-struct-801-red-'));
  try {
    await expect(proveFailStruct801(root, false)).rejects.toThrow('the remeasure must see the repaired native modules');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
