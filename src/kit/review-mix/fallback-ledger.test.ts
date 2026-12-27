import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordPlacementFallback } from './fallback-ledger.js';
import { fileReviewLedgerStore } from '../stage-ledger/review.js';

test('fallback transitions are retry safe and unreadable history fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'fallback-ledger-'));
  try {
    const input = { prs: [123], attemptId: 'attempt', from: 'claude-acp' as const, to: 'gemini-acp' as const, reason: 'limit', now: 1797426000000 };
    expect(recordPlacementFallback(root, input)).toBe(true);
    expect(recordPlacementFallback(root, input)).toBe(true);
    expect(recordPlacementFallback(root, { ...input, from: 'gemini-acp', to: 'terra' })).toBe(true);
    expect(fileReviewLedgerStore(root).read().rows.map(r => [r.meta?.from, r.meta?.reviewer])).toEqual([['claude-acp', 'gemini-acp'], ['gemini-acp', 'terra']]);
    mkdirSync(join(root, 'stage-ledger'), { recursive: true });
    writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), '{broken\n');
    expect(recordPlacementFallback(root, { ...input, attemptId: 'another' })).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
