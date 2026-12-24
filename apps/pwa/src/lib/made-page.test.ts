import { expect, test } from 'bun:test';
import { madePageDoc, ownPath, wantsInternet, withOwnFiles } from './made-page';

const files: Record<string, string> = {
  'styles.css': '@font-face{src:url(fonts/a.woff2)} .hero{background:url("img/bread.png")} .x::after{content:"</style>"}',
  'img/bread.png': 'PNG', 'fonts/a.woff2': 'FONT', 'app.js': 'document.title="</script>ok"',
};
const asked: string[] = [];
const read = async (path: string) => { asked.push(path); return files[path] === undefined ? null : new Response(files[path]); };

test('a page made in several files is drawn whole: its style, script and picture are put into it', async () => {
  const html = '<!doctype html><html><head><link rel="stylesheet" href="./styles.css?v=1"><link rel="stylesheet" href="https://fonts.example.test/a.css"><script defer src="app.js"></script></head>'
    + '<body><img alt="b" src="img/bread.png"><img src="missing.png"><main>빵</main></body></html>';
  const out = await withOwnFiles(html, 'index.html', read);
  expect(out).toContain(`url("data:image/png;base64,${btoa('PNG')}")`);
  expect(out).toContain(`url("data:font/woff2;base64,${btoa('FONT')}")`);
  expect(out).toContain(`<img alt="b" src="data:image/png;base64,${btoa('PNG')}">`);
  expect(out).toContain('<img src="missing.png">');
  expect(out.match(/<\/style>/g)).toHaveLength(1);
  // a deferred script runs where the page ends, and cannot close itself early
  expect(out.indexOf('document.title')).toBeGreaterThan(out.indexOf('빵'));
  expect(out).toContain('<\\/script>ok');
  expect(out).toContain('https://fonts.example.test/a.css');
  expect(asked.filter((path) => path === 'img/bread.png')).toHaveLength(1);
  expect(wantsInternet(out)).toBe(true);
});

test('only a path inside the folder is one of its files', () => {
  expect(ownPath('site/index.html', '../styles.css')).toBe('styles.css');
  expect(ownPath('index.html', '%EB%B9%B5.png')).toBe('빵.png');
  for (const ref of ['../secret.txt', '%2e%2e/secret.txt', 'https://a.example.test/x.css', '//a.example.test/x.css', 'file:///c:/x', 'C:\\x', 'data:text/css,x', '#menu', '']) expect(ownPath('index.html', ref)).toBeNull();
});

test('the closed policy comes before every word of the page', () => {
  const doc = madePageDoc('<!DOCTYPE html>\n<html><script>1</script></html>');
  expect(doc.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
  expect(madePageDoc('<p>x</p>').startsWith('<meta http-equiv=')).toBe(true);
});
