import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outcomeStats } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('large outcome ledgers count latest readback states and recent uncontracted actions', () => {
  const root = mkdtempSync(join(tmpdir(), 'outcome-large-')); dirs.push(root);
  const incidents = join(root, 'incidents'); mkdirSync(incidents);
  const states = ['pending', 'met', 'failed', 'failed'] as const;
  const rows = Array.from({ length: 4000 }, (_, i) => ({
    id: `wake:${i}`, state: states[i % 4], expect: { receipt: { mail: String(i), state: 'seen' } },
    ...(i % 4 === 3 ? { unmeasured: true } : {}),
  }));
  // A later transition supersedes the earlier pending row with the same id.
  rows.push({ id: 'wake:0', state: 'met', expect: { receipt: { mail: '0', state: 'seen' } } });
  writeFileSync(join(incidents, 'readbacks.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const acts = Array.from({ length: 5000 }, (_, i) => ({
    at: i < 4000 ? '2026-11-30T00:00:00.000Z' : '2026-11-28T00:00:00.000Z',
    action: i % 2 ? 'wake' : 'assign',
  }));
  writeFileSync(join(incidents, 'uncontracted.jsonl'), acts.map(row => JSON.stringify(row)).join('\n') + '\n');
  expect(outcomeStats(root, null, new Date('2026-11-30T12:00:00.000Z'))).toEqual({
    pending: 999, met: 1001, failed: 1000, unmeasured: 1000,
    uncontracted: [{ action: 'assign', n: 2000 }, { action: 'wake', n: 2000 }],
  });
});
