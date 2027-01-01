import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendLedger } from './land-graph.js';
import { readRepairWake } from '../kit/smart-merge/repair-lane.js';

test('a churn refusal decision wakes repair once per head, but ratchet failures do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'refusal-wake-'));
  try {
    const row = { at: '2026-12-22T00:00:00Z', mode: 'live' as const, pr: 42, head: 'abc', event: 'decision' as const, action: 'refuse' as const, cls: 'merge-conflict' as const, why: 'conflict' };
    appendLedger(root, row);
    expect(readRepairWake(root)?.prs).toEqual([{ pr: 42, head: 'abc', at: row.at }]);
    appendLedger(root, { ...row, at: '2026-12-22T00:01:00Z' });
    appendLedger(root, { ...row, pr: 43, cls: 'ratchet-preflight' });
    expect(readRepairWake(root)?.prs).toEqual([{ pr: 42, head: 'abc', at: row.at }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
