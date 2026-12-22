import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayGuard, replayUnmatched } from './GOAL-CEO-NOTIFY-NOISE-FLOOR-V2-PROOF.js';

test('L2 unmatched and empty inputs preserve delivery and mixed-origin batching', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ceo-v2-input-'));
  try { expect(await replayUnmatched(root)).toEqual({ empty: false, sends: 5, flushed: 2, kinds: ['mixed'] }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
test('L2 routine notices cannot bypass send guards or write a protected ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ceo-v2-guard-'));
  try { expect(await replayGuard(root)).toEqual({ refused: ['direct', 'outbound', 'deferred', 'ledger'], ledgerExists: false }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
