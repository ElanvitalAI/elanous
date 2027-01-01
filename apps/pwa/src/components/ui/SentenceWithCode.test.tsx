import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ALL_KO, screenWords } from '@/lib/screen-words';
import { SentenceWithCode } from './SentenceWithCode';

test('a sentence with a command in it is one row of the word list in each language', () => {
  const text = 'The agent has not taken a screenshot yet. Run {code} and refresh.';
  expect(renderToStaticMarkup(<SentenceWithCode text={text} code=":help" codeClassName="" />)).toBe('The agent has not taken a screenshot yet. Run <code class="">:help</code> and refresh.');
  expect(screenWords(text, true)).toBe('에이전트가 찍은 화면이 아직 없습니다. {code} 를 실행한 뒤 새로고침하세요.');
});

test('no word is left empty in Korean: an empty row would show its English', () => {
  expect(Object.entries(ALL_KO).filter(([, korean]) => !korean.trim()).map(([english]) => english)).toEqual([]);
});
