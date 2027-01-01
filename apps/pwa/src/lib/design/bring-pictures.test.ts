import { afterAll, beforeAll, expect, test } from 'bun:test';
import { inMessages, isBoardPicture, keepPictures, pictureChoice } from './bring-pictures';

const own = globalThis.FileReader;
beforeAll(() => { globalThis.FileReader = class { result = ''; onload: (() => void) | null = null; readAsDataURL(f: File) { void f.arrayBuffer().then((b) => { this.result = `data:${f.type || 'application/octet-stream'};base64,${Buffer.from(b).toString('base64')}`; this.onload?.(); }); } } as never; });
afterAll(() => { globalThis.FileReader = own; });

test('an iPhone or iPad hands over JPEG by itself, every other computer may choose HEIC', () => {
  expect(pictureChoice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0)' })).not.toContain('heic');
  expect(pictureChoice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 5 })).not.toContain('heic');
  expect(pictureChoice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 })).toContain('.heic');
  expect(pictureChoice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)' })).toContain('.heic');
});

test('what cannot come in is named with its reason and the rest come in, in their order', async () => {
  const sent: string[] = [], turns: number[] = [];
  const files = [new File(['a'], 'one.png', { type: 'image/png' }), new File(['a'], 'words.txt', { type: 'text/plain' }), new File(['a'], 'IMG_1.HEIC'), new File(['a'], 'away.jpg', { type: 'image/jpeg' })];
  const { kept, left } = await keepPictures(files, async (name, dataUrl) => { if (name === 'away.jpg') throw new Error('no'); sent.push(dataUrl.split(';')[0]!); return { dataUrl: name, width: 1, height: 2 }; }, (n) => turns.push(n));
  expect(kept.map((k) => k.name)).toEqual(['one', 'IMG_1']);
  expect(sent).toEqual(['data:image/png', 'data:image/heic']);
  expect(left).toEqual([{ name: 'words.txt', why: 'That is not a supported picture file.' }, { name: 'away.jpg', why: 'no' }]);
  expect(turns).toEqual([1, 2, 3, 4]);
  expect(isBoardPicture({ name: 'x.svg', type: 'image/svg+xml' })).toBe(false);
});

test('many large pictures go in several messages, few in one', () => {
  expect(inMessages([1, 2, 3], () => 1)).toEqual([[1, 2, 3]]);
  expect(inMessages([5, 5, 9], (n) => n, 10)).toEqual([[5, 5], [9]]);
  expect(inMessages([], () => 1)).toEqual([]);
});
