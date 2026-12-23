import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVerdictJobs } from './verdict-live.js';

test('unread and torn desk are unknown, not an empty list', () => {
  const root = mkdtempSync(join(tmpdir(), 'verdict-read-'));
  try {
    expect(readVerdictJobs(root)).toBeNull();
    const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
    expect(readVerdictJobs(root)).toEqual([]);
    writeFileSync(join(dir, 'torn.json'), '{');
    expect(readVerdictJobs(root)).toBeNull();
    writeFileSync(join(dir, 'torn.json'), JSON.stringify({ key: 'x', kind: 'pregate-light', params: {}, status: 'queued', submittedAt: '2026-12-23T00:00:00Z' }));
    expect(readVerdictJobs(root)?.length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
