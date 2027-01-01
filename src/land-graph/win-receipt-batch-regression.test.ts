import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReceiptBatch } from './win-receipt-batch-fixture.js';

test('100 uncached PRs match individual Windows receipt plans', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-batch-'));
  try { expect(checkReceiptBatch(root)).toBe(''); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
