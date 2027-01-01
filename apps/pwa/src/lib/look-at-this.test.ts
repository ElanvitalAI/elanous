import { expect, test } from 'bun:test';
import { answerAfter, freeCorner, lookPictureOf, whyWords } from './look-at-this';
import { LOOK_KO } from './words/look';

test('the card takes a corner with no browser in front of it, or none', () => {
  const page = { width: 1200, height: 800 }, card = { width: 360, height: 340 };
  expect(freeCorner(page, card, [])).toEqual({ left: 824, top: 444 });
  expect(freeCorner(page, card, [{ x: 600, y: 0, width: 600, height: 800 }])).toEqual({ left: 16, top: 444 });
  expect(freeCorner(page, card, [{ x: 0, y: 400, width: 1200, height: 400 }])).toEqual({ left: 824, top: 16 });
  expect(freeCorner(page, card, [{ x: 100, y: 0, width: 1100, height: 800 }])).toBeNull();
});

test('an answer that is none says «could not be taken», and every reason has Korean words', () => {
  expect(lookPictureOf(null)).toBeNull();
  expect(lookPictureOf({ id: 'a', file: { mime: 'text/html', base64: 'eA==' } })).toMatchObject({ why: 'failed' });
  expect(lookPictureOf({ id: 'a', over: [{ x: 1 }], why: 'toString' })).toEqual({ id: 'a', over: [], why: 'failed' });
  for (const why of ['private', 'secret-page', 'other-window', 'too-big', 'failed'] as const) expect(LOOK_KO[whyWords(why)]).toBeTruthy();
});

test('a new unanswered question cannot reuse the preceding answer', () => {
  const messages = [
    { role: 'user', content: '안녕하세요?' },
    { role: 'assistant', content: '안녕하세요.' },
    { role: 'user', content: 'Hello?' },
  ];
  expect(answerAfter(messages, 0)).toBe('');
  expect(answerAfter([...messages, { role: 'assistant', content: 'Hello.' }], 0)).toBe('Hello.');
});

test('only an answer after the sent line counts', () => {
  const old = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'old' }];
  expect(answerAfter(old, 2)).toBe('');
  expect(answerAfter([...old, { role: 'user', content: 'b' }, { role: 'assistant', content: ' new ' }], 2)).toBe('new');
});
