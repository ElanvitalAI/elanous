import { expect, test } from 'bun:test';
import { examplesFor } from './examples.js';

test('examples contain only allowed subjects and change after a wish', () => {
  expect(examplesFor(['그림', '방명록'], true)).toEqual(['그림 하나 만들어 주세요', '방명록 하나 부탁해요', '그림 하나 해 주세요']);
  expect(examplesFor(['그림', '방명록'], true, 1)).toEqual(['방명록 하나 더 만들어 주세요', '그림 하나 보여 주세요', '방명록 하나 해 주실래요']);
  expect(examplesFor(['그림'], true)).toEqual(['그림 하나 만들어 주세요', '그림 하나 부탁해요', '그림 하나 해 주세요']);
  expect(examplesFor([], true)).toEqual([]);
  expect(examplesFor(undefined, true)).toEqual([]);
  expect(examplesFor(['그림'], false)).toEqual([]);
});
