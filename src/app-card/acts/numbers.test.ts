import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppNumbers } from './numbers.js';
import { fingerprintAppSourceDirectory } from '../../nexus/apps/app-source-snapshot.js';

test('numbers remain private, prune by day, and do not change app fingerprints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-numbers-'));
  try {
    writeFileSync(join(dir, 'app.yaml'), 'test');
    const before = fingerprintAppSourceDirectory(dir, { includeGeneratedFiles: true });
    let clock = Date.parse('2026-01-01T23:59:00Z');
    const numbers = createAppNumbers(dir, () => clock, 2);
    const first = numbers.begin('192.0.2.1'); clock += 10; first(200, 3); first(500, 50);
    clock = Date.parse('2026-01-02T00:00:00Z');
    numbers.begin('192.0.2.1')(500, 4);
    const result = numbers.read();
    expect(result.requests).toBe(2);
    expect(result.errorShare).toBe(0.5);
    expect(result.days[0]!.visitors[0]).not.toBe(result.days[1]!.visitors[0]);
    expect(fingerprintAppSourceDirectory(dir, { includeGeneratedFiles: true })).toBe(before);
    const kept = readdirSync(join(dir, '.numbers')).map(file => readFileSync(join(dir, '.numbers', file), 'utf8')).join('');
    expect(kept).not.toContain('192.0.2.1');
    clock = Date.parse('2026-01-03T01:00:00Z');
    expect(numbers.read().requests).toBe(1);
    expect(readdirSync(join(dir, '.numbers'))).toEqual(['2026-01-02.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
