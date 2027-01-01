import { expect, test } from 'bun:test';
import { crossOsPlainSentence, crossOsResultLink } from './card-plain.js';

test('names both recorded computers and does not call skipped work complete', () => {
  const card = { legs: [
    { os: 'windows', app: 'Excel', reason: 'Made the table', status: 'done' },
    { os: 'macos', app: 'Pages', reason: 'Waiting for the table', status: 'skipped' },
  ] };
  expect(crossOsPlainSentence(card, false)).toBe('Windows (Excel): Made the table (completed); Mac (Pages): Waiting for the table (did not run).');
  expect(crossOsPlainSentence(card, true, text => ({ 'Made the table': '표를 만들었어요', 'Waiting for the table': '표를 기다렸어요' })[text] ?? text)).toBe('Windows의 Excel: 표를 만들었어요 (완료) 그리고 Mac의 Pages: 표를 기다렸어요 (실행하지 않음).');
  expect(crossOsPlainSentence({ legs: [card.legs[0]] }, false)).toBeNull();
});

test('returns one safe result link only when the two-computer job completed with a usable file', () => {
  const legs = [
    { os: 'windows', app: 'Excel', reason: 'Saved table.csv', status: 'done' },
    { os: 'macos', app: 'Pages', reason: 'Imported table.csv', status: 'done' },
  ];
  expect(crossOsResultLink({ status: 'done', legs, artifactRef: { id: 'a1', what: 'table.csv', app: 'Excel', where: '/tmp/out/table.csv' } }, false)).toEqual({
    href: 'file:///tmp/out/table.csv', label: 'Open result: table.csv',
  });
  expect(crossOsResultLink({ status: 'done', legs, artifactRef: { id: 'a1', what: 'table.csv', app: 'Excel', where: '/tmp/out/table.csv' } }, true)).toEqual({
    href: 'file:///tmp/out/table.csv', label: '결과 열기: table.csv',
  });
  expect(crossOsResultLink({ status: 'done', legs }, false)).toBeNull();
  expect(crossOsResultLink({ status: 'needs-human', legs, artifactRef: { id: 'a1', what: 'table.csv', app: 'Excel', where: '/tmp/out/table.csv' } }, false)).toBeNull();
  expect(crossOsResultLink({ status: 'done', legs, artifactRef: { id: 'a1', what: 'table.csv', app: 'Excel', where: 'javascript:alert(1)' } }, false)).toBeNull();
  expect(crossOsResultLink({ status: 'done', legs, artifactRef: { id: 'a1', what: 'table.csv', app: 'Excel', where: 'C:\\Out\\table.csv' } }, false)).toBeNull();
});
