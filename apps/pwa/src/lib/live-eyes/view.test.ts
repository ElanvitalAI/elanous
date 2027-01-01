import { expect, test } from 'bun:test';
import { safeViewTitle } from './view';

test('only a plain short title can be sent to the live service', () => {
  expect(safeViewTitle('Blue shoes')).toBe('Blue shoes');
  expect(safeViewTitle('운동화 상품')).toBe('운동화 상품');
  for (const unsafe of ['account@example.com', 'https://example.com/?token=secret', 'token abcdefghijk', 'api key 123456', 'sk-abcdefghijklmnopqrstuv', 'alice@example.com — Inbox', '', 'a'.repeat(30)]) {
    expect(safeViewTitle(unsafe)).toBeNull();
  }
});
