import { expect, test } from 'bun:test';
import { chatFileAddress, chatFileName, chatFilePlace } from './chat-file';

test('a place on the computer is recognised; an address of the web or the app is not', () => {
  for (const [href, place] of [
    ['/tmp/elanous-attachments/att-a-bbbb/small.png', '/tmp/elanous-attachments/att-a-bbbb/small.png'],
    ['/tmp/elanous-attachments/att-a-bbbb/%EC%82%AC%EC%A7%84%201.png', '/tmp/elanous-attachments/att-a-bbbb/사진 1.png'],
    ['file:///private/tmp/x/100%25.csv', '/private/tmp/x/100%.csv'], ['/Users/a/Downloads/b.txt', '/Users/a/Downloads/b.txt'], ['C:\\Users\\a\\b.txt', 'C:\\Users\\a\\b.txt'],
  ] as const) expect(chatFilePlace(href)).toBe(place);
  for (const href of [undefined, '', '/app/chat/', '/v1/attachments/att-a-bbbb', 'https://example.com/tmp/x.png', '#top', 'mailto:a@b.c', 'tmp/x.png']) expect(chatFilePlace(href)).toBeNull();
  expect(chatFileName('/tmp/x/사진 1.png')).toBe('사진 1.png');
  expect(chatFileAddress('s 1', '/tmp/a&b.png')).toBe('/v1/chat-files/raw?session=s+1&path=%2Ftmp%2Fa%26b.png');
});
