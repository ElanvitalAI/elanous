import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonlTail, readJsonlTailCached, type TailCursor } from './index.js';

test('warm reads consume only appended bytes and bounded fingerprints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-tail-'));
  try {
    const file = join(dir, 'events.jsonl');
    const policy = { decode: (line: string): string => JSON.parse(line).id };
    writeFileSync(file, '{"id":"a"}\n'.repeat(100));
    const initial = readJsonlTail(file, null, policy);
    expect(initial.bytesRead).toBe(1100);
    const same = readJsonlTail(file, initial.state, policy);
    expect(same.bytesRead).toBe(128);
    expect(same.rows).toBe(initial.rows);

    appendFileSync(file, '{"id":"b"}');
    const pending = readJsonlTail(file, same.state, policy);
    expect(pending.rows.length).toBe(100);
    expect(pending.bytesRead).toBe(138);
    appendFileSync(file, '\n');
    const appended = readJsonlTail(file, pending.state, policy);
    expect(appended.kind).toBe('append');
    expect(appended.bytesRead).toBe(129);
    expect(appended.rows.slice(-2)).toEqual(['a', 'b']);

    appendFileSync(file, 'bad json\n');
    expect(() => readJsonlTail(file, appended.state, policy)).toThrow(SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file changed while decoding is rejected instead of publishing a partial snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-tail-race-'));
  try {
    const file = join(dir, 'events.jsonl');
    writeFileSync(file, '{"id":"a"}\n');
    let changed = false;
    const policy = { decode(line: string): string {
      if (!changed) { changed = true; appendFileSync(file, '{"id":"b"}\n'); }
      return JSON.parse(line).id;
    } };
    expect(() => readJsonlTail(file, null, policy)).toThrow('changed during read');
    const retry = readJsonlTail(file, null, policy);
    expect(retry.rows).toEqual(['a', 'b']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('same-size middle rewrite invalidates the direct cursor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-tail-middle-'));
  try {
    const file = join(dir, 'events.jsonl');
    const policy = { decode: (line: string): string => JSON.parse(line).id };
    writeFileSync(file, '{"id":"a"}\n'.repeat(100));
    const first = readJsonlTail(file, null, policy);
    writeFileSync(file, '{"id":"a"}\n'.repeat(50) + '{"id":"b"}\n' + '{"id":"a"}\n'.repeat(49));
    const changed = readJsonlTail(file, first.state, policy);
    expect(changed.kind).toBe('full');
    expect(changed.rows[50]).toBe('b');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('independent state roots keep their own rows and missing files stay missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-tail-roots-'));
  try {
    const firstFile = join(dir, 'account-a.jsonl');
    const secondFile = join(dir, 'account-b.jsonl');
    const missingFile = join(dir, 'missing.jsonl');
    const cache = new Map<string, TailCursor<string>>();
    const policy = { decode: (line: string): string => JSON.parse(line).id };
    writeFileSync(firstFile, '{"id":"a"}\n');
    writeFileSync(secondFile, '{"id":"b"}\n');
    expect(readJsonlTailCached(cache, firstFile, policy).rows).toEqual(['a']);
    expect(readJsonlTailCached(cache, secondFile, policy).rows).toEqual(['b']);
    expect(readJsonlTailCached(cache, missingFile, policy).kind).toBe('missing');
    appendFileSync(firstFile, '{"id":"c"}\n');
    expect(readJsonlTailCached(cache, firstFile, policy).rows).toEqual(['a', 'c']);
    expect(readJsonlTailCached(cache, secondFile, policy).rows).toEqual(['b']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('short appends retain enough fingerprint data to detect a later rewrite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-tail-short-'));
  try {
    const file = join(dir, 'events.jsonl');
    const policy = { decode: (line: string): string => JSON.parse(line).id };
    writeFileSync(file, '{"id":"a"}\n');
    const first = readJsonlTail(file, null, policy);
    expect(first.bytesRead).toBe(11);
    appendFileSync(file, '{"id":"b"}\n');
    const second = readJsonlTail(file, first.state, policy);
    expect(second.bytesRead).toBe(33);
    appendFileSync(file, '{"id":"c"}\n');
    const third = readJsonlTail(file, second.state, policy);
    expect(third.bytesRead).toBe(55);
    expect(third.rows).toEqual(['a', 'b', 'c']);

    // Same inode, longer file: a changed prefix must invalidate the cursor.
    writeFileSync(file, '{"id":"x"}\n{"id":"b"}\n{"id":"c"}\n{"id":"d"}\n');
    const rewritten = readJsonlTail(file, third.state, policy);
    expect(rewritten.kind).toBe('full');
    expect(rewritten.rows).toEqual(['x', 'b', 'c', 'd']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
