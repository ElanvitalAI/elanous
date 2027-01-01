import { expect, test } from 'bun:test';
import { bookWords, preparedToast } from './guest-prepared.js';
import { REACH } from './guest-book.js';

test('the words of a plain line are found without an AI, everything else is left alone', () => {
  for (const [said, words] of [
    ['방명록에 축하합니다 라고 남겨 줘', '축하합니다'], ['«오래오래 번창하세요» 라고 방명록에 적어 주세요', '오래오래 번창하세요'], ['또 놀러 올게요 방명록에 남겨 줘. 나는 민지야', '또 놀러 올게요'], ['정말 멋지다고 방명록에 써 줘', '정말 멋지다'],
    ['please write What a lovely evening in the guest book', 'What a lovely evening'], ['방명록에 남겨 줘', ''], ['방명록 보여 줘', ''], ['방명록에 010-0000-5678 로 전화 주세요 라고 남겨 줘', ''], [`방명록에 ${'가'.repeat(81)} 라고 남겨 줘`, ''],
  ] as const) expect([said, bookWords(said)]).toEqual([said, words]);
});

test('a prepared toast says that it is one, and the next hour has another', () => {
  const at = (hour: number) => preparedToast(new Date(2027, 0, 12, hour)); // not-policy: hours of an evening
  expect(at(19)).not.toBe(at(20)); for (const hour of [18, 19, 20]) { expect(at(hour)).toContain('미리 써 둔'); expect(REACH.test(at(hour))).toBe(false); expect(at(hour)).not.toMatch(/\d/u); }
});
