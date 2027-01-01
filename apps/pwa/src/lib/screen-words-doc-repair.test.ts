import { expect, test } from 'bun:test';
import { screenWords } from './screen-words';

test('broken document and new document words both remain available', () => {
  expect(screenWords('Try to fix', true)).toBe('고쳐 보기');
  expect(screenWords('Create document', true)).toBe('문서 만들기');
  expect(screenWords('Try to fix', false)).toBe('Try to fix');
  expect(screenWords('Line {line}, column {column}', true, { line: 3, column: 4 })).toBe('3번째 줄 4번째 칸');
});
