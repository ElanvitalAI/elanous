import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastLines } from './last-lines.js';

test('the end of a file read from its end is the end of the whole file', () => {
  const root = mkdtempSync(join(tmpdir(), 'last-lines-')), file = join(root, 'a.jsonl');
  try {
    const long = Array.from({ length: 900 }, (_, i) => `${i} ${'막힘'.repeat(i % 9)}`).join('\n');
    for (const text of ['', 'one', 'one\n', '\n\n\n', long, `${long}\n`, `${'x'.repeat(5000)}\nend\n`]) {
      writeFileSync(file, text);
      for (const count of [1, 2, 40, 2000]) for (const step of [1, 7, 64, 1 << 20])
        expect(lastLines(file, count, step)).toEqual(readFileSync(file, 'utf8').split('\n').slice(-count));
    }
    expect(() => lastLines(join(root, 'none'), 1)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
