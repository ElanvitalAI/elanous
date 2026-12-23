import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { replay } from './GOAL-RECEIPT-CARRY-WIN-RERUN-LOOP-PROOF.js';

test('#47932 ten Windows ticks, new head and exact verdicts after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carry-rerun-'));
  try { expect(await replay(root)).toEqual({ firstHead: 1, nextHead: 1 }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, loadSimKitPolicy().run.wallBudgetMs);
