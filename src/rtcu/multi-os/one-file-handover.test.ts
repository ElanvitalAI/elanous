import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { oneFileHandover, savedTableIsTheOne } from './one-file-handover.js';
import { tableBytes } from './verified-table.js';

test('reads only «save it» and «open it» on the Mac after a table in Windows', () => {
  expect(oneFileHandover('윈도우에서 사과 12 배 7 표를 만들어서 맥에 저장해줘')).toEqual({ ask: '사과 12 배 7 표를 만들어서', then: 'save' });
  expect(oneFileHandover('가상 PC에서 사과 12 표 만들고 이 컴퓨터에서 그 파일을 열어 주세요')).toEqual({ ask: '사과 12 표 만들고', then: 'open' });
  expect(oneFileHandover('Make a table with apples 12 in Windows and save it on this Mac')).toEqual({ ask: 'Make a table with apples 12', then: 'save' });
  expect(oneFileHandover('On the virtual PC make a table with apples 12 and save it on this Mac')).toEqual({ ask: 'make a table with apples 12', then: 'save' });
  expect(oneFileHandover('Windows make a table apples 12, Mac open it')).toEqual({ ask: 'make a table apples 12', then: 'open' });
  for (const other of ['윈도우에서 엑셀 정리하고 맥 키노트에 넣어줘', '윈도우에서 표 만들고 맥에서 지워줘', '윈도우에서 표 만들고 맥에서 열어서 고쳐줘', '윈도우에서 표 만들고 맥에 저장하지 마',
    '맥에서 표 만들고 윈도우에서 열어줘', '윈도우와 맥의 차이를 알려줘', 'Windows make a table, Mac check it, Windows update it', 'Make a table in Windows and do not open it on this Mac',
    'Make a table in Windows and open it on this Mac and delete the old one']) expect(oneFileHandover(other)).toBeNull();
});

test('a file is the table of the card only by size, checksum and content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'one-file-'));
  try {
    const rows = [['품목', 'Total'], ['a "b"', '12']], bytes = tableBytes(rows), sha = createHash('sha256').update(bytes).digest('hex');
    const file = join(dir, 'table.csv'), at = (name: string, text: Uint8Array) => { const path = join(dir, name); writeFileSync(path, text); return path; };
    writeFileSync(file, bytes);
    expect(savedTableIsTheOne(file, rows, sha)).toBe(true);
    expect(savedTableIsTheOne(file, rows, undefined)).toBe(false);
    expect(savedTableIsTheOne(file, rows, 'a'.repeat(64))).toBe(false);
    expect(savedTableIsTheOne(file, [['품목', 'Total'], ['a "b"', '13']], sha)).toBe(false);
    expect(savedTableIsTheOne(at('longer.csv', Buffer.concat([bytes, Buffer.from('\r\n')])), rows, sha)).toBe(false);
    expect(savedTableIsTheOne(at('table.command', bytes), rows, sha)).toBe(false);
    expect(savedTableIsTheOne(join(dir, 'none.csv'), rows, sha)).toBe(false);
    symlinkSync(file, join(dir, 'link.csv'));
    expect(savedTableIsTheOne(join(dir, 'link.csv'), rows, sha)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
