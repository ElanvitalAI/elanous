import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyVerifyParity } from './body-verify-parity.js';

test('the same verify node routes PASS and FAIL through all six bodies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-verify-parity-'));
  try {
    expect(await bodyVerifyParity(root)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
