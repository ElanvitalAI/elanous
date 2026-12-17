import { afterAll, test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { siteFixtureFromClone, loadSiteFixture, handleSiteFixtureEvent } from '../ux-sim/site-fixtures/site-fixture.js';

const root = mkdtempSync(join(tmpdir(), 'simkit-clone-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('webclone mirror becomes an inert, network-zero SimKit site', () => {
  const source = join(root, 'mirror');
  mkdirSync(join(source, '_a', 'img'), { recursive: true });
  writeFileSync(join(source, 'index.html'), '<h1>Example Store</h1><script src="https://remote.test/app.js"></script><img src="_a/img/hero.png">');
  writeFileSync(join(source, '_a', 'img', 'hero.png'), 'image-bytes');
  writeFileSync(join(source, 'MIRROR.json'), JSON.stringify({ items: [
    { kind: 'page', localPath: 'index.html', status: 200 },
    { kind: 'image', localPath: '_a/img/hero.png', status: 200 },
  ] }));
  const out = join(root, 'from-mirror');
  const result = siteFixtureFromClone(source, out);
  expect(result.status).toBe('saved');
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  expect(html).toContain('Example Store');
  expect(html).toContain('_a/img/hero.png');
  expect(html).not.toContain('remote.test');
  expect(handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: out }).status).toBe('loaded');
});

test('project capture becomes an inert site and invalid inputs preserve existing rejection', () => {
  const capture = join(root, 'screen.png');
  writeFileSync(capture, 'capture-bytes');
  const out = join(root, 'from-capture');
  expect(siteFixtureFromClone(capture, out).status).toBe('saved');
  expect(loadSiteFixture(out).document.querySelector('img')?.getAttribute('src')).toBe('capture.png');
  expect(readFileSync(join(out, 'capture.png'), 'utf8')).toBe('capture-bytes');
  expect(siteFixtureFromClone(join(root, 'missing'), join(root, 'invalid')).status).toBe('rejected');
  expect(existsSync(join(root, 'invalid'))).toBe(false);
});

test('an unsupported source with a missing output parent is rejected without throwing or creating output', () => {
  // 출처: #45488 review must #1 — input kind is checked before mkdtempSync, so no staging dir is attempted.
  const notes = join(root, 'notes.txt');
  writeFileSync(notes, 'plain text');
  const out = join(root, 'no-such-parent', 'site');
  let result: ReturnType<typeof siteFixtureFromClone> | undefined;
  expect(() => { result = siteFixtureFromClone(notes, out); }).not.toThrow();
  expect(result).toMatchObject({ status: 'rejected', reason: 'source must be a webclone mirror or project capture image' });
  expect(existsSync(join(root, 'no-such-parent'))).toBe(false);
  // A supported source with a missing output parent is also a rejection, not an exception.
  const capture = join(root, 'shot.png');
  writeFileSync(capture, 'capture-bytes');
  expect(() => siteFixtureFromClone(capture, out)).not.toThrow();
  expect(siteFixtureFromClone(capture, out).status).toBe('rejected');
});

test('the CLI imports the source page of a mirror started below the site root', async () => {
  const source = join(root, 'store-mirror');
  const url = 'https://example.test/store/';
  mkdirSync(join(source, 'store'), { recursive: true });
  mkdirSync(join(source, '_a', 'image'), { recursive: true });
  writeFileSync(join(source, 'store', 'index.html'), '<h1>Store catalog</h1><script src="https://example.test/app.js"></script>');
  writeFileSync(join(source, '_a', 'image', 'catalog.png'), 'catalog-image');
  writeFileSync(join(source, 'MIRROR.json'), JSON.stringify({ source: `${url}?lang=en#catalog`, items: [
    { url, kind: 'page', localPath: 'store/index.html', status: 200 },
    { url: 'https://example.test/catalog.png', kind: 'image', localPath: '_a/image/catalog.png', status: 200 },
  ] }));
  const out = join(root, 'catalog-fixture');
  const { exitCode, stdout } = await simCli(['sim', 'fixture-from-clone', source, '--out', out, '--json'], {
    mode: 'spawn', allowPaths: [['sim', 'fixture-from-clone']], timeoutMs: 25_000,
  });
  expect(exitCode).toBe(0);
  expect(JSON.parse(stdout).status).toBe('saved');
  const { document } = loadSiteFixture(out);
  expect(document.querySelector('h1')?.textContent).toBe('Store catalog');
  expect(document.querySelector('script')).toBeNull();
  expect(document.querySelector('img')?.getAttribute('src')).toBe('_a/image/catalog.png');
  expect(readFileSync(join(out, '_a', 'image', 'catalog.png'), 'utf8')).toBe('catalog-image');
}, 30_000);
