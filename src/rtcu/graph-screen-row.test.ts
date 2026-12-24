import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noteGraphScreen } from './graph-screen-row.js';

test('writes one screen row under the graph number', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-screen-'));
  try {
    expect(noteGraphScreen(root, 'graph-123', { status: 'done', part: 'part-1' })).toBe(true);
    const rows = readFileSync(join(root, 'rtcu', 'run-surfaces.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ run: 'graph-123', surface: 'screen', what: 'done', part: 'part-1' });
    expect(Number.isFinite(Date.parse(rows[0].at))).toBe(true);
    expect(noteGraphScreen(root, '../bad', { status: 'failed' })).toBe(false);
    expect(noteGraphScreen(root, 'graph-456', { status: 'failed', road: 'browser', roadReason: 'The page is open.' })).toBe(true);
    const last = JSON.parse(readFileSync(join(root, 'rtcu', 'run-surfaces.jsonl'), 'utf8').trim().split('\n')[1]);
    expect(last).toMatchObject({ run: 'graph-456', surface: 'screen', what: 'failed' });
    expect(last.part).toBeUndefined();
    expect(last.road).toBe('browser');
    expect(last.roadReason).toBe('The page is open.');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
