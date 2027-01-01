import { expect, test } from 'bun:test';
import { EditorState } from '@codemirror/state';
import { cellShown, cellsOf, factsOf, fileText, findHeading, headingAddress, linkedPath, newColumn, newRow, openText, plainHeading, readOutline, setCell, setFact, withoutColumn, type LineEdit } from './markdown-rules';

const edit = (raw: string, ...changes: { from: number; to?: number; insert: string }[]) => {
  const { text, shape } = openText(raw), start = EditorState.create({ doc: text });
  const step = start.update({ changes });
  return fileText(shape, start.doc, step.changes, step.state.doc);
};
const apply = (lines: readonly string[], edits: readonly LineEdit[]) => lines.map((line, at) => edits.filter((one) => one.line === at).reduce((text, one) => text.slice(0, one.from) + one.text + text.slice(one.to), line));

test('a file that nobody edited is the same file, and an edit changes only its own lines', () => {
  for (const raw of ['a\nb\n', 'a\r\nb\r\n', '\ufeffa\r\nb', 'a\nb\r\nc\rd\n\n', '', '\n', 'trailing  \n\ttab\n']) expect(edit(raw)).toBe(raw);
  expect(edit('a\r\nb\nc\r\n', { from: 2, to: 3, insert: 'B' })).toBe('a\r\nB\nc\r\n');
  expect(edit('a\r\nb\nc\r\n', { from: 1, insert: '\nnew' })).toBe('a\r\nnew\r\nb\nc\r\n'); // a new line gets the usual end of this file
  expect(edit('a\r\nb\r\nc\n', { from: 0, to: 2, insert: '' })).toBe('b\r\nc\n');
});

test('headings and blocks', () => {
  const { headings, blocks } = readOutline(['---', 'title: x', '---', '# One #', '```sh', '# no heading', '```', '| a | b |', '|---|---|', '| 1 | 2 |', '', '> [!note] Plan', '> text', '', '~~~', '## no', '~~~', '## 2. 둘 **굵게**', '```mermaid', 'graph TD', '```', 'a | b', 'no table']);
  expect(headings).toEqual([{ level: 1, text: 'One', line: 3 }, { level: 2, text: '2. 둘 **굵게**', line: 17 }]);
  expect(blocks.map((one) => [one.kind, one.from, one.to])).toEqual([['front', 1, 3], ['code', 5, 7], ['table', 8, 10], ['callout', 12, 13], ['code', 15, 17], ['mermaid', 19, 21]]);
  expect(readOutline(['---', 'no end']).blocks).toEqual([]); expect(readOutline(['```', 'open']).blocks).toEqual([{ kind: 'code', from: 1, to: 2 }]);
  expect(plainHeading('**a** [b](c) [[d|e]] `f`')).toBe('a b e f'); expect(headingAddress('0. 한 줄 ⊕ 우산')).toBe('0-한-줄--우산');
  expect(findHeading(headings, '#2-둘-굵게')?.line).toBe(17); expect(findHeading(headings, '2. 둘 굵게')?.line).toBe(17); expect(findHeading(headings, 'nowhere')).toBeUndefined();
});

test('a link to another document stays inside the folder', () => {
  expect(linkedPath('docs/a/one.md', '../b/two.md#part')).toEqual({ path: 'docs/b/two.md', ref: 'part' });
  expect(linkedPath('one.md', '%ED%95%9C.md')).toEqual({ path: '한.md' }); expect(linkedPath('docs/one.md', '#here')).toEqual({ path: 'docs/one.md', ref: 'here' });
  for (const href of ['https://x.test/a.md', 'javascript:alert(1)', '//x.test', '../../up.md', '']) expect(linkedPath('docs/one.md', href)).toBeUndefined();
});

test('tables: only the edited cell of a line changes', () => {
  const lines = ['| Name   | Note |', '|:-------|------|', '| 가나   | a \\| b |', '| short |'];
  expect(cellsOf(lines[2]!).map((one) => lines[2]!.slice(one.from, one.to))).toEqual(['가나', 'a \\| b']); expect(cellShown('a \\| b<br>c')).toBe('a | b\nc');
  expect(cellsOf('a | b').map((one) => 'a | b'.slice(one.from, one.to))).toEqual(['a', 'b']); expect(cellsOf('|  |  |')).toHaveLength(2); expect(cellsOf('| a')).toHaveLength(1);
  expect(apply(lines, [setCell(lines, 2, 0, '다라 | 마\n바')!])).toEqual([lines[0]!, lines[1]!, '| 다라 \\| 마<br>바   | a \\| b |', lines[3]!]);
  expect(setCell(lines, 2, 1, 'a | b')).toBeUndefined(); expect(apply(lines, [setCell(lines, 3, 1, 'x')!])[3]).toBe('| short | x |');
  expect(apply(['| a |  |'], [setCell(['| a |  |'], 0, 1, 'x')!])[0]).toBe('| a | x |');
  expect(newRow(lines, 0)).toEqual({ after: 1, text: '|  |  |' }); expect(newRow(lines, 2).after).toBe(2);
  expect(apply(lines.slice(0, 3), newColumn(lines.slice(0, 3), 0))).toEqual(['| Name   |  | Note |', '|:-------| --- |------|', '| 가나   |  | a \\| b |']);
  expect(apply(['a | b', '--|--', '1 | 2'], newColumn(['a | b', '--|--', '1 | 2'], 1)).map((line) => cellsOf(line).length)).toEqual([3, 3, 3]);
  expect(apply(lines.slice(0, 3), withoutColumn(lines.slice(0, 3), 0))).toEqual(['| Note |', '|------|', '| a \\| b |']); expect(apply(['a | b'], withoutColumn(['a | b'], 0))).toEqual([' b']);
  expect(withoutColumn(['| a |', '|---|'], 0)).toEqual([]);
});

test('facts on top: only the value of one line changes; more than plain facts stays text', () => {
  const lines = ['---', 'title: 봄 행사', 'tags: [a, b]', 'when:   2027-01-04  ', 'by: "가: 나"', 'empty:', '---'];
  expect(factsOf(lines)!.map((one) => [one.name, one.shown, one.kind])).toEqual([['title', '봄 행사', 'text'], ['tags', 'a, b', 'list'], ['when', '2027-01-04', 'text'], ['by', '가: 나', 'text'], ['empty', '', 'text']]);
  const now = (line: number, text: string) => { const edit = setFact(lines, line, text); return edit ? apply(lines, [edit])[line] : undefined; };
  expect(now(1, '여름')).toBe('title: 여름'); expect(now(1, '여름: 밤')).toBe('title: "여름: 밤"'); expect(now(1, '- x')).toBe('title: "- x"'); expect(now(1, '')).toBe('title: ');
  expect(now(2, 'a, b, c]')).toBe('tags: [a, b, c]'); expect(now(3, '2027-01-05')).toBe('when:   2027-01-05  '); expect(now(4, '다')).toBe('by: "다"'); expect(now(5, 'x')).toBe('empty: x'); expect(now(1, '봄 행사 ')).toBeUndefined();
  for (const odd of [['---', 'a:', '  - b', '---'], ['---', 'a: |', '  b', '---'], ['---', 'a: {b: 1}', '---'], ['---', '# only a remark', '---'], ['---', '---']]) expect(factsOf(odd)).toBeUndefined();
});
