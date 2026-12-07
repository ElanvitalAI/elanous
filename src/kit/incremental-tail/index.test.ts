import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonlTail } from './index.js';

test('warm reads consume only appended bytes and bounded fingerprints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incremental-tail-'));
  try {
    const file = join(dir, 'events.jsonl');
    const policy = { decode: (line: string): string => JSON.parse(line).id };
    writeFileSync(file, '{"id":"a"}\n'.repeat(100));
    const initial = readJsonlTail(file, null, policy);
    expect(initial.bytesRead).toBe(1228);
    const same = readJsonlTail(file, initial.state, policy);
    expect(same.bytesRead).toBe(128);
    expect(same.rows).toBe(initial.rows);

    appendFileSync(file, '{"id":"b"}');
    const pending = readJsonlTail(file, same.state, policy);
    expect(pending.rows.length).toBe(100);
    expect(pending.bytesRead).toBe(202);
    appendFileSync(file, '\n');
    const appended = readJsonlTail(file, pending.state, policy);
    expect(appended.kind).toBe('append');
    expect(appended.bytesRead).toBe(193);
    expect(appended.rows.slice(-2)).toEqual(['a', 'b']);

    appendFileSync(file, 'bad json\n');
    expect(() => readJsonlTail(file, appended.state, policy)).toThrow(SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
