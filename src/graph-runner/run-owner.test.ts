import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mayTouch, noteOwner } from './run-owner';

describe('run owner', () => {
  test('reserves once and admits only the recorded person', () => {
    const root = mkdtempSync(join(tmpdir(), 'run-owner-'));
    const row = { runId: 'run-1', graph: 'design-one-line', person: 'person-1', at: '2026-01-01T00:00:00Z' };
    expect(noteOwner(root, row)).toBe(true);
    expect(noteOwner(root, { ...row, person: 'person-2' })).toBe(false);
    expect(mayTouch(root, 'run-1', 'person-1')).toBe(true);
    expect(mayTouch(root, 'run-1', 'person-2')).toBe(false);
    expect(mayTouch(root, 'run-1', null)).toBe(false);
    expect(mayTouch(root, 'unknown', 'person-1')).toBe(false);
    expect(noteOwner(root, { ...row, runId: '../escape' })).toBe(false);
    writeFileSync(join(root, 'run-owners', 'run-1.json'), '{broken');
    expect(mayTouch(root, 'run-1', 'person-1')).toBe(false);
  });
  test('refuses an unwritable root', () => {
    const root = mkdtempSync(join(tmpdir(), 'run-owner-'));
    writeFileSync(join(root, 'run-owners'), 'not a directory');
    expect(noteOwner(root, { runId: 'r', graph: 'g', person: 'p', at: 'now' })).toBe(false);
  });
});
