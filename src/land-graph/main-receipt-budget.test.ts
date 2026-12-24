import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mainReceiptBudgetCase } from './main-receipt-budget-case.js';

test('all main proofs in one pass share a deadline and keep other facts', () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'main-receipt-budget-'));
  try { expect(mainReceiptBudgetCase(root)).toEqual([]); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // Runner ceiling only; the contract uses a fake clock and discrete git calls.
