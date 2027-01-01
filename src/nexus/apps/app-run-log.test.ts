import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppRunLog, readAppRunLogDirectory } from './app-run-log.js';

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'elanous-app-run-log-'));
}

describe('app run logs', () => {
  test('keeps timestamped stdout and stderr after a crash and masks vault values', () => {
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'run', version: 'v1.2.3', secrets: ['vault-secret'] });
    store.append('stdout', 'started\nlast line before crash\n');
    store.append('stderr', 'Error: failed\n    at main (app.ts:1:1)\n');
    store.close();
    const records = store.read();
    expect(records.map(record => record.line)).toEqual([
      'started', 'last line before crash', 'Error: failed', '    at main (app.ts:1:1)',
    ]);
    expect(records.every(record => /^\d{4}-\d\d-\d\dT/.test(record.time) && record.version === 'v1.2.3')).toBe(true);
    expect(records.filter(record => record.stream === 'stderr')).toHaveLength(2);

    const masked = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'secret', version: 'v1', secrets: ['vault-secret'] });
    masked.append('stdout', 'token=vault-secret\n');
    masked.close();
    expect(masked.read()[0]?.line).toBe('token=[redacted · 12 characters]');
    expect(readFileSync(join(masked.directory, 'current.jsonl'), 'utf8')).not.toContain('vault-secret');
  });

  test('masks a generated vault value split between output chunks before retention', () => {
    const value = randomBytes(24).toString('hex');
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'split', version: 'v', secrets: [value] });
    store.append('stdout', value.slice(0, 24));
    store.append('stdout', value.slice(24) + '\n');
    store.close();
    expect(store.read()[0]?.line).toBe('[redacted · 48 characters]');
    expect(readFileSync(join(store.directory, 'current.jsonl'), 'utf8')).not.toContain(value);
  });

  test('does not retain the beginning of a secret crossing the line limit', () => {
    const value = randomBytes(24).toString('hex');
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'split-limit', version: 'v', secrets: [value], policy: { maxFileBytes: 1024, maxFiles: 2, maxLineBytes: 64 } }); // 출처: .rules/30-harness/testing-gates.md R-TST36 — fixture forces a split.
    store.append('stdout', 'x'.repeat(40) + value.slice(0, 25));
    store.append('stdout', value.slice(25) + '\n');
    store.close();
    expect(readFileSync(join(store.directory, 'current.jsonl'), 'utf8')).not.toContain(value.slice(0, 5));
  });

  test('masks a secret before truncating a completed oversized line', () => {
    const value = randomBytes(24).toString('hex');
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'line-limit', version: 'v', secrets: [value], policy: { maxFileBytes: 1024, maxFiles: 2, maxLineBytes: 64 } }); // 출처: .rules/30-harness/testing-gates.md R-TST36 — fixture forces truncation.
    store.append('stdout', 'x'.repeat(40) + value + '\n');
    store.close();
    expect(readFileSync(join(store.directory, 'current.jsonl'), 'utf8')).not.toContain(value.slice(0, 5));
  });

  test('flush does not expose an unfinished value across chunks', () => {
    const value = randomBytes(24).toString('hex');
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'flush', version: 'v', secrets: [value] });
    store.append('stdout', value.slice(0, 24));
    store.flush();
    store.append('stdout', value.slice(24) + '\n');
    store.close();
    const retained = store.read().map(row => row.line).join('');
    expect(retained.includes(value)).toBe(false);
    expect(retained.includes(value.slice(0, 24))).toBe(false);
  });

  test('rotates and bounds newest lines, truncates oversized lines, and counts binary output', () => {
    // 출처: .rules/30-harness/testing-gates.md R-TST36 — small fixture limits force rotation and line truncation with the inputs below, not a production budget.
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'bounded', version: 'v', policy: { maxFileBytes: 1024, maxFiles: 2, maxLineBytes: 64 } });
    for (let index = 0; index < 100; index += 1) store.append('stdout', `line-${index}-${'x'.repeat(40)}\n`);
    store.append('stdout', `${'y'.repeat(200)}\n`);
    store.append('stdout', 'partial-without-a-newline-' + 'z'.repeat(5000));
    store.append('stdout', 'discarded-tail\nkept-after-truncation\n');
    store.append('stdout', 'text before binary');
    store.append('stdout', Buffer.from([0, 1, 2, 3]));
    store.close();
    const records = store.read();
    expect(records.at(-1)).toMatchObject({ binaryBytes: 4, stream: 'stdout' });
    expect(records.some(record => record.line === 'text before binary')).toBe(true);
    expect(records.some(record => record.line === 'kept-after-truncation')).toBe(true);
    expect(records.some(record => record.truncated === true && record.line?.endsWith('[truncated]'))).toBe(true);
    expect(records.at(-1)?.line).toBeUndefined();
    expect(records.some(record => record.line?.includes('line-99-'))).toBe(true);
    const bytes = readdirSync(store.directory).reduce((sum, name) => sum + statSync(join(store.directory, name)).size, 0);
    expect(bytes).toBeLessThanOrEqual(2 * 1024);
  });

  test('supports since and errors-only retrieval in oldest-to-newest order', () => {
    let tick = 0;
    const store = createAppRunLog({ root: tempRoot(), ownerId: 'owner', runId: 'query', version: 'v', now: () => new Date(1_700_000_000_000 + tick++ * 1000) });
    store.append('stdout', 'one\n');
    const since = new Date(1_700_000_001_000).toISOString();
    store.append('stderr', 'two\n');
    store.append('stdout', 'three\n');
    store.close();
    expect(store.read({ since }).map(record => record.line)).toEqual(['two', 'three']);
    expect(store.read({ errorsOnly: true }).map(record => record.line)).toEqual(['two']);
    expect(store.read({ limit: 1 }).map(record => record.line)).toEqual(['three']);
    expect(readAppRunLogDirectory(store.directory, { limit: 2 })).toEqual(store.read().slice(-2));
    expect(() => readAppRunLogDirectory(join(store.directory, 'missing'))).toThrow();
  });
});
