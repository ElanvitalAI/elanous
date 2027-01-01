// 출처: 12-28, found while the train's picks were measured: a FAIL review beside a receipt without a digest got «receipt-security-repair» and boarded in the fast lane.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate } from './FAIL-NEVER-HIDDEN-BY-RECEIPT.js';
test('an unreadable security record never hides an open FAIL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fail-hidden-'));
  try { expect((await gate(root)).errors).toEqual([]); } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
