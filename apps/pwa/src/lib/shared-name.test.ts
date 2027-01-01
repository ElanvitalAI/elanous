import { expect, test } from 'bun:test';
import { chatName, namedByCamera } from './shared-name';
import { screenWords } from './screen-words';

const ko = (text: string): string => screenWords(text, true);

test('a file name of a camera reads as a photo and its time; a name a person gave stays', () => {
  const at = new Date(2026, 11, 29, 17, 18).toISOString();
  expect(namedByCamera('IMG_0596.JPG', ko, at)).toBe('사진 · 17:18');
  expect(namedByCamera('Screenshot 2026-12-29 at 17.18.png', ko, at)).toBe('사진 · 17:18');
  expect(namedByCamera('IMG_0596.JPG', ko)).toBe('사진');
  expect(namedByCamera('스크린샷, 2026-12-29 오전 10.10.04.png', ko, at)).toBe('사진 · 17:18');
  expect(namedByCamera('가마 메뉴.jpg', ko, at)).toBe('가마 메뉴.jpg');
  expect(namedByCamera('IMG 검사 결과', ko, at)).toBe('IMG 검사 결과');
});

test('the conversations the app names are named in the language of the screen', () => {
  expect(chatName('Secretary', ko)).toBe('비서');
  expect(chatName('Telegram chat', ko)).toBe('텔레그램 대화');
  expect(chatName('Secretary of state', ko)).toBe('Secretary of state');
});
