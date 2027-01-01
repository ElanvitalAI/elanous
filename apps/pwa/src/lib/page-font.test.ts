import { expect, test } from 'bun:test';
import { withPageFont, type FontPiece } from './page-font';

const page = '<!doctype html><html data-kit="sage"><head><title>x</title></head><body>가</body></html>';
const pieces = (): FontPiece[] => [{ url: 'http://x/latin', range: 'U+20-7E' }, { url: 'http://x/korean', range: 'U+3131, U+AC00-AC10' }, { url: 'http://x/other', range: 'U+4E00-9FFF' }];
test('a kit page gets the pieces of its own letters once; a font that cannot be read leaves the page as it was; another page is not touched', async () => {
  const asked: string[] = [];
  const gone = (async (url: string) => { asked.push(url); return new Response('', { status: 404 }); }) as unknown as typeof fetch;
  expect(await withPageFont(page, gone, pieces)).toBe(page);
  const there = (async (url: string) => { asked.push(url); return new Response(new Uint8Array([1, 2, 3])); }) as unknown as typeof fetch;
  const done = await withPageFont(page, there, pieces);
  expect(done.match(/src:url\(data:font\/woff2;base64,AQID\) format\("woff2"\);unicode-range:[^}]+/g)?.map((one) => one.split('range:')[1])).toEqual(['U+20-7E', 'U+3131, U+AC00-AC10']);
  expect(await withPageFont(done, there, pieces)).toBe(done);
  await withPageFont(page, there, pieces);
  expect(asked).toEqual(['http://x/latin', 'http://x/korean', 'http://x/latin', 'http://x/korean']);
  expect(await withPageFont('<html><head></head></html>', there, pieces)).toBe('<html><head></head></html>');
});
