import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeSignsPerHour } from './live.js';

 test('judge ledger counts only readable sign events inside the hour', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-measure-'));
  const dir = join(root, 'loop-agents/judge-butler');
  const file = join(dir, 'cases.jsonl');
  const now = Date.parse('2026-12-23T12:00:00Z');
  const row = (kind: string, at: string) => JSON.stringify({ kind, at });
  try {
    expect(judgeSignsPerHour(root, now)).toBeNull();
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, '');
    expect(judgeSignsPerHour(root, now)).toBeNull();
    writeFileSync(file, [row('sign', '2026-12-23T11:00:00Z'), row('sign-refused', '2026-12-23T11:30:00Z'), row('sign', '2026-12-23T12:01:00Z')].join('\n'));
    expect(judgeSignsPerHour(root, now)).toBe(0);
    writeFileSync(file, [row('sign', '2026-12-23T11:01:00Z'), row('sign', '2026-12-23T12:00:00Z')].join('\n'));
    expect(judgeSignsPerHour(root, now)).toBe(2);
    expect(judgeSignsPerHour(root, now)).toBe(2);
    writeFileSync(file, `${row('sign', '2026-12-23T11:01:00Z')}\n{`);
    expect(judgeSignsPerHour(root, now)).toBeNull();
    writeFileSync(file, row('sign', 'unknown'));
    expect(judgeSignsPerHour(root, now)).toBeNull();
    writeFileSync(file, row('sign', '2026-12-23T11:01:00Z'));
    writeFileSync(`${file}.1`, 'old');
    expect(judgeSignsPerHour(root, now)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
