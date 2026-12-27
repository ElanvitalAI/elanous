import { expect, test } from 'bun:test';
import { withPageFont } from './page-font';

const page = '<!doctype html><html data-kit="sage"><head><title>x</title></head><body></body></html>';
test('a kit page gets the font inside it once; a font that cannot be read leaves the page as it was; another page is not touched', async () => {
  let asked = 0;
  const gone = (async () => { asked += 1; return new Response('', { status: 404 }); }) as unknown as typeof fetch;
  expect(await withPageFont(page, gone)).toBe(page);
  const there = (async () => { asked += 1; return new Response(new Uint8Array([1, 2, 3])); }) as unknown as typeof fetch;
  const done = await withPageFont(page, there);
  expect(done).toContain('src:url(data:font/woff2;base64,AQID)');
  expect(await withPageFont(done, there)).toBe(done);
  await withPageFont(page, there);
  expect(asked).toBe(2);
  expect(await withPageFont('<html><head></head></html>', there)).toBe('<html><head></head></html>');
});
