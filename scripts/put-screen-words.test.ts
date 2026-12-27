import { expect, test } from 'bun:test';
import { fixedKorean, spokenWords } from './fixed-korean.js';
import { putWords } from './put-screen-words.js';

const PAGE = `const NAMES = ['열기'];
export function A({ n }: { n: number }) {
  return <p title="닫기">
    열기
    {korean ? '저장' : 'Save'}
    {\`\${n}개\`}</p>;
}
`;

test('whole lines are put through the word list, the rest is named', () => {
  const done = putWords('a.tsx', PAGE, new Map([['열기', 'Open'], ['닫기', "Don't keep"], ['저장', 'Save']]));
  expect(done.source).toBe(`const NAMES = ['Open'];
export function A({ n }: { n: number }) {
  return <p title={t('Don\\'t keep')}>
    {t('Open')}
    {korean ? '저장' : 'Save'}
    {\`\${n}개\`}</p>;
}
`);
  expect(done.used).toEqual([['Open', '열기'], ["Don't keep", '닫기']]);
  expect(done.left).toEqual(['a.tsx:1 module level: call t() where it is drawn: Open', 'a.tsx:6 개']);
  expect(fixedKorean('a.tsx', done.source)).toEqual([{ file: 'a.tsx', line: 6, text: '개' }]);
  expect(spokenWords('a.tsx', done.source)).toEqual(["Don't keep", 'Open']);
});

test('a choice by language that runs over several lines is left alone', () => {
  const page = `export const A = ({ korean }: { korean: boolean }) => korean
  ? <p title="닫기">
    열기</p>
  : <p title="Close">Open</p>;
export const B = {
  ko:
    '저장',
  en: 'Save',
};
`;
  const done = putWords('b.tsx', page, new Map([['열기', 'Open'], ['닫기', 'Close'], ['저장', 'Save']]));
  expect(done).toEqual({ source: page, used: [], left: [] });
  expect(fixedKorean('b.tsx', page)).toEqual([]);
});
