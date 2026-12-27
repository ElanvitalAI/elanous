import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordStudioStartup } from './startup.js';

test('startup records only studio, time and duration, and rejects invalid values', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-startup-'));
  try {
    recordStudioStartup(root, 'atelier', 0);
    expect(() => recordStudioStartup(root, '../private', 1)).toThrow();
    expect(() => recordStudioStartup(root, 'atelier', NaN)).toThrow();
    const rows = readFileSync(join(root, 'studio-measures/startup.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['at', 'elapsedMs', 'studio']);
    expect(rows[0].studio).toBe('atelier');
    expect(rows[0].elapsedMs).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
