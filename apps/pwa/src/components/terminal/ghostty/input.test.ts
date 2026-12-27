import { expect, test } from 'bun:test';
import { halfOfAStop, imeKeyDisposition, typedDelta } from './input';

test('plain Hangul keydowns belong to the input method unless Ctrl or Command is held', () => {
  for (const key of ['ᄒ', 'ㅎ', 'ꥠ', '한', '힯']) {
    for (const keyCode of [71, 229]) {
      expect(imeKeyDisposition({ key, keyCode, isComposing: false, ctrlKey: false, metaKey: false }, false)).toBe('ime');
    }
  }
  expect(imeKeyDisposition({ key: 'ㅎ', keyCode: 71, isComposing: false, ctrlKey: true, metaKey: false }, false)).toBe('key');
  expect(imeKeyDisposition({ key: 'ㅎ', keyCode: 71, isComposing: false, ctrlKey: false, metaKey: true }, false)).toBe('key');
});

/** What a shell line holds after these bytes (DEL takes one character). */
const line = (bytes: string): string => [...bytes].reduce((all, ch) => ch === '\x7f' ? [...all].slice(0, -1).join('') : all + ch, '');

test('an iPad keyboard that rewrites the letter before the cursor leaves joined Hangul in the shell', () => {
  let held = '', sent = '';
  for (const now of ['ㅎ', '하', '한', '한ㄱ', '한그', '한글', '한글 ', '한글 o', '한글 ok']) { sent += typedDelta(held, now); held = now; }
  expect(line(sent)).toBe('한글 ok');
});

test('letters that arrive together are all sent, and a letter taken away is taken away once', () => {
  expect(typedDelta('ec', 'echo')).toBe('ho');
  expect(typedDelta('echo', 'ech')).toBe('\x7f');
  expect(typedDelta('각', '가가')).toBe('\x7f가가');
  expect(typedDelta('echo', 'echo')).toBe('');
});

test('two spaces stay two spaces when the system rewrites them to a full stop', () => {
  let held = '', sent = '';
  for (const now of ['a', 'a ', 'a. ', 'a. b']) { sent += typedDelta(held, now); held = now; } // macOS: with the second space
  expect(line(sent)).toBe('a  b');
  expect(typedDelta('a  ', 'a. ')).toBe(''); // or just after it
  expect(typedDelta('a ', 'a .')).toBe('.'); // a full stop someone typed
});

test('two spaces, one delete: one space is left, and typing goes on from there', () => {
  let held = '', sent = '';
  for (const now of ['a', 'a ', 'a. ', 'a.', 'a.b', 'a.bc']) { sent += typedDelta(held, now); held = now; }
  expect(line(sent)).toBe('a bc');
});

test('an iPad rewrites two spaces in two steps, and the shell still gets two spaces', () => {
  let held = '', sent = '';
  for (const [kind, now] of [['insertText', 'a'], ['insertText', 'a '], ['insertReplacementText', 'a.'], ['insertText', 'a. '], ['insertText', 'a. b']] as const) {
    if (halfOfAStop(kind, held, now)) continue;
    sent += typedDelta(held, now); held = now;
  }
  expect(sent).toBe('a  b');
  expect(halfOfAStop('insertText', 'a ', 'a.')).toBe(false);
});
