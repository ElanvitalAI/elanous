import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { doubledInFiles, doubledWords, fixedKorean, OWN_LISTS, spokenWords, wordFiles } from './fixed-korean.js';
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

test('every English line that is written twice is named with its files, also two on one line and in one file', () => {
  expect(doubledWords([
    { file: 'a.ts', source: "const KO = { 'Open': '열기', Save: '저장',\n  \"Don't keep\": '닫기', \"Don't keep\": '버리기' };" },
    { file: 'b.ts', source: "export const B_KO: Readonly<Record<string, string>> = { Save: '저장', 'Open': '열기' };\nexport const B_EN = { Later: 'Later' };\nconst C_KO = { Later: '나중에' };" },
  ])).toEqual(['«Open» is written in a.ts and in b.ts', '«Save» is written in a.ts and in b.ts', "«Don't keep» is written in a.ts and in a.ts"]);
});

test('the word files of the pages hold every English line once', () => {
  expect(doubledInFiles(wordFiles(join(import.meta.dir, '../apps/pwa/src/lib')))).toEqual([]);
});

test('a list of its own may say another word, until the joined list takes it in', () => {
  // Named one by one: a third list needs its reason in OWN_LISTS and here.
  expect(Object.keys(OWN_LISTS)).toEqual(['words/my-apps.ts', 'words/design-system-names.ts']);
  const card = { file: 'words/my-apps.ts', source: "const A_KO = { Live: '공개 중' };" }, joined = { file: 'screen-words.ts', source: "const KO = { Live: '하는 중' };" };
  expect(doubledInFiles([joined, card])).toEqual([]);
  expect(doubledInFiles([joined, { ...card, source: "const A_KO = { Live: '공개 중', Live: '열림' };" }])).toHaveLength(1);
  expect(doubledInFiles([joined, { ...card, file: 'words/other.ts' }])).toHaveLength(1);
  expect(doubledInFiles([{ ...joined, source: `import { A_KO } from './words/my-apps';\n${joined.source}` }, card])).toHaveLength(1);
});
