import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenStatus, statusText } from './green-status.js';

test('bookkeeping status preserves absent, complete, partial and broken records', () => {
  const root = mkdtempSync(join(tmpdir(), 'bookkeeping-status-'));
  try {
    const path = join(root, 'loop-agents/judge-butler/last-tick.json');
    const read = () => greenStatus({ root, stampRoot: root, now: 0, history: () => [], values: () => ({ width: 1, plan_min: 10 }) });
    expect(read().bookkeeping).toBeNull();
    mkdirSync(join(root, 'loop-agents/judge-butler'), { recursive: true });
    writeFileSync(path, JSON.stringify({ bookkeeping: [{ cell: 'A', accepted: true, complete: true, reasons: [{ cause: 'number', why: 'missing' }] }] }));
    const complete = read();
    expect(complete.bookkeeping).toEqual({ total: 1, causes: { number: ['A'], 'follow-up': [], address: [] } });
    expect(statusText(complete)).toContain('서류만 기다리는 칸: 1');
    for (const text of ['{"partial":true,"bookkeeping":[]}', '{broken']) {
      writeFileSync(path, text);
      const invalid = read();
      expect(invalid.bookkeeping).toBeNull();
      expect(invalid.unknown.some(line => line.startsWith('서류만 기다리는 칸: '))).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
