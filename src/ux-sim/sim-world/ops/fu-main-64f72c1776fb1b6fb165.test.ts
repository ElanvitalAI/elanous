import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeObjects, identities, readRevisionTests } from './fu-main-64f72c1776fb1b6fb165.js';

test('suite names and comments do not capture subsequent tests', () => {
  const names = identities('example.test.ts', `
    describe('suite (', () => { /* ) ( */ test('inside )', () => {}); });
    // describe('fake (', () => test('fake', () => {}));
    test('after', () => {});
    describe('other )', () => { it('nested', () => {}); });
  `);
  expect(names).toContain('example.test.ts > suite ( > inside )');
  expect(names).toContain('example.test.ts > after');
  expect(names).not.toContain('example.test.ts > suite ( > after');
  expect(names).not.toContain('example.test.ts > fake');
  expect(names).toContain('example.test.ts > other ) > nested');
});

test('revision scan reads committed blobs rather than modified or deleted working files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'revision-scan-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test');
    writeFileSync(join(dir, 'sample.test.ts'), "test('committed', () => {});\n");
    git('add', 'sample.test.ts');
    git('commit', '-qm', 'fixture');
    const revision = git('rev-parse', 'HEAD').toString().trim();
    writeFileSync(join(dir, 'sample.test.ts'), "test('changed', () => {});\n");
    expect(readRevisionTests(dir, revision).entries).toEqual([{ file: 'sample.test.ts', src: "test('committed', () => {});\n" }]);
    unlinkSync(join(dir, 'sample.test.ts'));
    expect(readRevisionTests(dir, revision).entries).toEqual([{ file: 'sample.test.ts', src: "test('committed', () => {});\n" }]);
    expect(() => readRevisionTests(dir, 'missing-revision')).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('missing and truncated batch objects are errors, not empty scans', () => {
  expect(() => decodeObjects(Buffer.from('abc missing\n'), ['abc'])).toThrow();
  expect(() => decodeObjects(Buffer.from('abc blob 4\nab\n'), ['abc'])).toThrow();
  expect(() => decodeObjects(Buffer.alloc(0), ['abc'])).toThrow();
  expect(decodeObjects(Buffer.from('abc blob 3\néx\n'), ['abc'])).toEqual(['éx']);
});
