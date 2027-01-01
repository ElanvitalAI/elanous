import { expect, test } from 'bun:test';
import { screenWords } from './screen-words';

test('document search and canvas editing words both survive the merge', () => {
  expect(screenWords('Search all documents', true)).toBe('모든 문서 검색');
  expect(screenWords('Document search failed.', true)).toBe('문서 검색을 하지 못했습니다.');
  expect(screenWords('Add text card', true)).toBe('글 카드 더하기');
  expect(screenWords('Search all documents', false)).toBe('Search all documents');
});

test('document search and the first-document door both survive the merge', () => {
  expect(screenWords('Search all documents', true)).toBe('모든 문서 검색');
  expect(screenWords('Document search failed.', true)).toBe('문서 검색을 하지 못했습니다.');
  expect(screenWords('Make the first document', true)).toBe('첫 문서 만들기');
  expect(screenWords('Make the first document', false)).toBe('Make the first document');
});

test('document search and version notices both survive the merge', () => {
  expect(screenWords('Search all documents', true)).toBe('모든 문서 검색');
  expect(screenWords('The changed content was loaded.', true)).toBe('바뀐 내용을 불러왔어요');
});

test('document search and PDF search words both survive the merge', () => {
  expect(screenWords('Search all documents', true)).toBe('모든 문서 검색');
  expect(screenWords('This PDF has no text.', true)).toBe('글자가 없는 PDF 예요');
  expect(screenWords('Could not search this PDF.', true)).toBe('이 PDF에서 찾을 수 없어요.');
  expect(screenWords('This PDF has no text.', false)).toBe('This PDF has no text.');
});
