import { expect, test } from 'bun:test';
import { twoPartRequest } from './two-part-request.js';

test('an explicitly independent pair is shown without a dependency', () => {
  expect(twoPartRequest('Independently: Windows make a table; Mac write a note')).toEqual([
    { computer: 'windows', words: 'Independently: Windows make a table;', usesResultOf: null },
    { computer: 'mac', words: 'Mac write a note', usesResultOf: null },
  ]);
  expect(twoPartRequest('Windows make a table, Mac check it')?.[1]?.usesResultOf).toBe(0);
});

test('recognizes explicit computers in sentence order and preserves the link', () => {
  expect(twoPartRequest('맥에서 정리하고 Windows에 넣어줘')).toEqual([
    { computer: 'mac', words: '맥에서 정리하고', usesResultOf: null },
    { computer: 'windows', words: 'Windows에 넣어줘', usesResultOf: 0 },
  ]);
  expect(twoPartRequest('PC에서 엑셀 정리하고 이 컴퓨터에서 열어줘')).toEqual([
    { computer: 'windows', words: 'PC에서 엑셀 정리하고', usesResultOf: null },
    { computer: 'mac', words: '이 컴퓨터에서 열어줘', usesResultOf: 0 },
  ]);
  expect(twoPartRequest('Windows make a table, Mac check it, Windows update it')).toEqual([
    { computer: 'windows', words: 'Windows make a table,', usesResultOf: null },
    { computer: 'mac', words: 'Mac check it,', usesResultOf: 0 },
    { computer: 'windows', words: 'Windows update it', usesResultOf: 1 },
  ]);
  for (const text of ['', 'Windows', 'Mac', 'PC', '윈도우에서 엑셀 정리', '맥 키노트', 'Windows Windows', 'Windows Mac Mac', 'Windows Mac Windows Mac']) expect(twoPartRequest(text)).toBeNull();
});
