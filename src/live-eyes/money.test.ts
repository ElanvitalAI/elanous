import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRows, spentOn, writeRow } from './money.js';

describe('live eyes daily usage records', () => {
  test('counts the latest record per talk and refuses a broken record', () => {
    const root = mkdtempSync(join(tmpdir(), 'live-eyes-money-'));
    try {
      const base = { kind: 'live-eyes.talk@1' as const, id: 'talk', at: '2027-01-01T12:00:00Z', seconds: 60, counted: 'clock' as const };
      writeRow(root, { ...base, step: 'begin', usd: 0 });
      writeRow(root, { ...base, step: 'end', usd: 0.12 });
      expect(spentOn(readRows(root), new Date(base.at))).toBe(0.12);
      appendFileSync(join(root, 'live-eyes', 'talks.jsonl'), '{broken\n');
      expect(() => readRows(root)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
