import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mainReceiptHistoryCase } from './main-receipt-history-case.js';

test('whole-tree history timeout narrows to PR paths within the same limits', () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'main-receipt-history-'));
  try { expect(mainReceiptHistoryCase(root)).toEqual([]); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // Runner ceiling only; the contract uses a fake clock and discrete git calls.
