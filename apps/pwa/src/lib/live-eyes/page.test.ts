import { expect, test } from 'bun:test';
import { asksPagePrice, withLivePage } from './page';

test('a price question uses fresh page data, and unreadable data cannot start an answer', async () => {
  expect(asksPagePrice('What is the price?')).toBe(true);
  expect(asksPagePrice('얼마예요?')).toBe(true);
  expect(asksPagePrice('What colour is it?')).toBe(false);
  const passed: Array<string | null> = [];
  const send = async (text: string | null) => { passed.push(text); return 'sent'; };
  expect(await withLivePage('How much?', send, async () => 'page data')).toBe('sent');
  expect(await withLivePage('How much?', send, async () => '')).toBeNull();
  expect(await withLivePage('How much?', send, async () => { throw new Error('cut'); })).toBeNull();
  expect(await withLivePage('What colour?', send, async () => { throw new Error('should not read'); })).toBe('sent');
  expect(passed).toEqual(['page data', null]);
});
