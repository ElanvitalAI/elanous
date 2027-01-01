import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { CHAT_REMARK_PLUGINS, MARKDOWN_REMARK_PLUGINS } from './markdown-render';

const html = (text: string, plugins = CHAT_REMARK_PLUGINS) => renderToStaticMarkup(<ReactMarkdown remarkPlugins={plugins}>{text}</ReactMarkdown>);

test('a line of an answer stays a line, also around bold words and inside a list entry', () => {
  expect(html('빨\n주\n노')).toBe('<p>빨<br/>\n주<br/>\n노</p>');
  expect(html('**이름**\n주소 **서울\n강남**')).toBe('<p><strong>이름</strong><br/>\n주소 <strong>서울<br/>\n강남</strong></p>');
  expect(html('- one\n  more')).toContain('one<br/>\nmore');
  const long = '이 문장은 아주 길어서 한 줄에 다 들어가지 않고 화면에서 저절로 여러 줄로 나뉘어 보이는 그런 긴 문장이라고 할 수 있습니다.';
  expect(html(`${long}\n${long}`)).toContain('<br/>');
});
test('lists, tables, code, headings and text wrapped at a page width are as before', () => {
  for (const same of [
    '- one\n- two\n  - three\n\n1. a\n2. b', '| a | b |\n|---|---|\n| 1 | 2 |', '```js\na\nb\n```', '`a\nb`', '# Head\ntext', 'one\n\ntwo', 'hard  \nbreak',
    'The house stands at the end of a long road that runs along the river and\nthrough the old town, where the market was held every Thursday until the\nlast war.',
  ]) expect(html(same)).toBe(html(same, MARKDOWN_REMARK_PLUGINS));
});
test('two ranges in one line are not struck out; two tildes still are', () => {
  for (const text of ['1~10명이면 3~5일 걸립니다', '1~2월과 3~4월', '| 인원 | 기간 |\n|---|---|\n| 1~10명, 11~20명 | 3~5일 |']) {
    expect(html(text)).not.toContain('<del>');
    expect(html(text)).toContain('~');
  }
  expect(html('~~옛 값~~ 새 값')).toBe('<p><del>옛 값</del> 새 값</p>');
});
