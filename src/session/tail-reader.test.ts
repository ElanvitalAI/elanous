// ELN-TUI-TYPING-LATENCY — the incremental store read: append, compaction (tmp + rename), truncation, in-place rewrite,
// partial trailing line. Expected values are literals in this file (not product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSessionTail } from './tail-reader.js';

const dirs: string[] = [];
function storeFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tail-reader-'));
  dirs.push(dir);
  return join(dir, 's.jsonl');
}
const line = (content: string) => `${JSON.stringify({ role: 'user', content, ts: '2026-12-05T00:00:00.000Z' })}\n`;
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('readSessionTail', () => {
  test('append: only new rows are parsed and old rows keep their identity', () => {
    const file = storeFile();
    writeFileSync(file, line('a') + line('b'));
    const first = readSessionTail(file, null);
    expect(first.kind).toBe('full');
    expect(first.rows.map(r => r.content)).toEqual(['a', 'b']);
    appendFileSync(file, line('c'));
    const second = readSessionTail(file, first.state);
    expect(second.kind).toBe('append');
    expect(second.added).toBe(1);
    expect(second.rows.map(r => r.content)).toEqual(['a', 'b', 'c']);
    expect(second.rows[0]).toBe(first.rows[0]!);
    expect(second.rows[1]).toBe(first.rows[1]!);
  });

  test('unchanged file is a no-op read', () => {
    const file = storeFile();
    writeFileSync(file, line('a'));
    const first = readSessionTail(file, null);
    const again = readSessionTail(file, first.state);
    expect(again.kind).toBe('same');
    expect(again.rows).toBe(first.rows);
  });

  test('compaction: tmp + rename (new inode) is a full read', () => {
    const file = storeFile();
    writeFileSync(file, line('a') + line('b') + line('c'));
    const first = readSessionTail(file, null);
    writeFileSync(`${file}.tmp`, line('summary') + line('c') + line('d') + line('e'));
    renameSync(`${file}.tmp`, file);
    const second = readSessionTail(file, first.state);
    expect(second.kind).toBe('full');
    expect(second.rows.map(r => r.content)).toEqual(['summary', 'c', 'd', 'e']);
  });

  test('truncation (reset to empty, then new rows) is a full read', () => {
    const file = storeFile();
    writeFileSync(file, line('a') + line('b'));
    const first = readSessionTail(file, null);
    writeFileSync(file, '');
    const emptied = readSessionTail(file, first.state);
    expect(emptied.kind).toBe('full');
    expect(emptied.rows).toEqual([]);
    appendFileSync(file, line('x'));
    expect(readSessionTail(file, emptied.state).rows.map(r => r.content)).toEqual(['x']);
  });

  test('in-place rewrite that grows the file (same inode, bytes before the offset changed) is a full read', () => {
    const file = storeFile();
    writeFileSync(file, line('a') + line('b'));
    const first = readSessionTail(file, null);
    writeFileSync(file, line('A-rewritten-longer') + line('b') + line('c'));
    const second = readSessionTail(file, first.state);
    expect(second.kind).toBe('full');
    expect(second.rows.map(r => r.content)).toEqual(['A-rewritten-longer', 'b', 'c']);
  });

  test('a trailing line still being written stays pending until it is complete', () => {
    const file = storeFile();
    const full = line('한글 row');
    const bytes = Buffer.from(full);
    writeFileSync(file, line('a'));
    // Cut inside the multibyte character: the half line is not JSON yet.
    appendFileSync(file, bytes.subarray(0, 30));
    const first = readSessionTail(file, null);
    expect(first.rows.map(r => r.content)).toEqual(['a']);
    appendFileSync(file, bytes.subarray(30));
    const second = readSessionTail(file, first.state);
    expect(second.kind).toBe('append');
    expect(second.rows.map(r => r.content)).toEqual(['a', '한글 row']);
  });

  test('a file that shrinks into the pending partial line is a full read (no negative-length read)', () => {
    const file = storeFile();
    writeFileSync(file, line('a') + '{"role":"user","content":"half');
    const first = readSessionTail(file, null);
    expect(first.rows.map(r => r.content)).toEqual(['a']);
    // Shorter than offset + partial, still ≥ offset: the half line was cut back.
    writeFileSync(file, line('a') + '{"ro');
    const second = readSessionTail(file, first.state);
    expect(second.kind).toBe('full');
    expect(second.rows.map(r => r.content)).toEqual(['a']);
  });

  test('an in-place rewrite of an early row in a long file (same tail bytes) is a full read', () => {
    const file = storeFile();
    const tail = Array.from({ length: 50 }, (_, i) => line(`row-${i}`)).join('');
    writeFileSync(file, line('first original!') + tail); // 15 chars, as the rewrite below
    const first = readSessionTail(file, null);
    // Same length, same last bytes, only the first row edited in place.
    writeFileSync(file, line('FIRST REWRITTEN') + tail);
    const second = readSessionTail(file, first.state);
    expect(second.kind).toBe('full');
    expect(second.rows[0]!.content).toBe('FIRST REWRITTEN');
    expect(second.rows.length).toBe(51);
  });

  test('a malformed complete line is skipped like loadSession, and a missing file reads empty', () => {
    const file = storeFile();
    writeFileSync(file, line('a') + '{not json\n' + line('b'));
    expect(readSessionTail(file, null).rows.map(r => r.content)).toEqual(['a', 'b']);
    expect(readSessionTail(join(file, 'nope'), null)).toMatchObject({ kind: 'missing', rows: [] });
  });
});
