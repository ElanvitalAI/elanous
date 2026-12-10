import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { handleSiteFixtureEvent, loadSiteFixture, saveSiteFixture } from './site-fixture.js';
import { loadSimKitPolicy } from '../simkit/policy.js';

test('saves a manifest and loads CSS and font rules through the event', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-fixture-'));
  try {
    const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
    writeFileSync(join(src, 'index.html'), '<link rel="stylesheet" href="site.css"><img src="image.png">');
    writeFileSync(join(src, 'site.css'), '@font-face { font-family: Sample; src: url(font.woff2) } h1 { color: red }');
    writeFileSync(join(src, 'font.woff2'), 'font'); writeFileSync(join(src, 'image.png'), 'image');
    const saved = saveSiteFixture(src, out);
    expect(saved.status).toBe('saved');
    if (saved.status !== 'saved') throw new Error(saved.reason);
    expect(saved.manifest.files).toHaveLength(4);
    expect(saved.manifest.files.find(f => f.file === 'font.woff2')?.sha256).toBe('795ea3efa43d0872b63bf0067be97553b46983e4f075097669391e9d15388ecc');
    const result = handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: out });
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') throw new Error(result.reason);
    expect(result.document.styleSheets[0]?.cssRules.length).toBe(2);
    expect(result.document.styleSheets[0]?.cssRules[0]?.cssText).toContain('@font-face');
    writeFileSync(join(out, 'font.woff2'), 'tampered');
    expect(() => loadSiteFixture(out)).toThrow('integrity mismatch');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects data stylesheet before saving instead of silently dropping CSS', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-data-css-'));
  try {
    const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
    const href = 'data:text/plain,h1%7Bcolor:red%7D';
    expect(loadSimKitPolicy().siteFixture.schemes).toContain('data');
    writeFileSync(join(src, 'index.html'), `<link rel="alternate STYLESHEET" href="${href}">`);
    const result = saveSiteFixture(src, out);
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected') expect(result.references).toContain(href);
    expect(existsSync(out)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects legacy fixtures containing a data stylesheet during load', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-legacy-data-css-'));
  try {
    const html = '<link rel="stylesheet" href="data:text/plain,h1%7Bcolor:red%7D">';
    writeFileSync(join(root, 'index.html'), html);
    writeFileSync(join(root, 'manifest.json'), JSON.stringify({ bytes: Buffer.byteLength(html), files: [{ file: 'index.html', bytes: Buffer.byteLength(html), sha256: createHash('sha256').update(html).digest('hex') }] }));
    expect(() => loadSiteFixture(root)).toThrow('unsupported stylesheet reference');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('loads stylesheet relationship tokens case-insensitively', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-rel-'));
  try {
    const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
    writeFileSync(join(src, 'index.html'), '<link rel="alternate stylesheet" href="a.css"><link rel="STYLESHEET" href="b.css">');
    writeFileSync(join(src, 'a.css'), 'h1 { color: red }');
    writeFileSync(join(src, 'b.css'), 'h2 { color: blue }');
    expect(saveSiteFixture(src, out).status).toBe('saved');
    const document = loadSiteFixture(out).document;
    expect(document.styleSheets.length).toBe(2);
    expect(document.styleSheets[0]?.cssRules[0]?.cssText).toContain('red');
    expect(document.styleSheets[1]?.cssRules[0]?.cssText).toContain('blue');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects oversized input and reports remote references before writing', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-fixture-'));
  try {
    const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
    writeFileSync(join(src, 'index.html'), '<script src="https://example.com/app.js"></script>');
    const remote = saveSiteFixture(src, out);
    expect(remote.status).toBe('rejected');
    if (remote.status !== 'rejected') throw new Error('expected rejection');
    expect(remote.references).toContain('https://example.com/app.js'); expect(existsSync(out)).toBe(false);
    writeFileSync(join(src, 'big'), Buffer.alloc(loadSimKitPolicy().siteFixture.maxBytes + 1));
    const big = saveSiteFixture(src, out);
    expect(big.status).toBe('rejected'); expect(big.reason).toContain('max_bytes'); expect(existsSync(out)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('refuses files removed from the manifest even when subsequently tampered', () => {
  for (const missing of ['index.html', 'site.css']) {
    const root = mkdtempSync(join(tmpdir(), 'site-manifest-'));
    try {
      const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
      writeFileSync(join(src, 'index.html'), '<link rel="stylesheet" href="site.css">');
      writeFileSync(join(src, 'site.css'), 'h1 { color: red }');
      expect(saveSiteFixture(src, out).status).toBe('saved');
      const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
      manifest.files = manifest.files.filter((entry: {file: string}) => entry.file !== missing);
      writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest));
      writeFileSync(join(out, missing), missing === 'index.html' ? '<h1>tampered</h1>' : 'h1 { color: blue }');
      expect(() => loadSiteFixture(out)).toThrow('manifest');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('rejects a huge sparse file before reading it and does not create output', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-sparse-'));
  try {
    const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
    writeFileSync(join(src, 'index.html'), '<h1>Hi</h1>');
    writeFileSync(join(src, 'huge'), ''); truncateSync(join(src, 'huge'), 1024 ** 4);
    const result = saveSiteFixture(src, out);
    expect(result.status).toBe('rejected');
    expect(result.reason).toContain('max_bytes');
    expect(existsSync(out)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rewrites allowed in-pack file URLs but rejects file URLs outside the pack', () => {
  const root = mkdtempSync(join(tmpdir(), 'site-file-url-'));
  try {
    const src = join(root, 'src'), out = join(root, 'out'); mkdirSync(src);
    writeFileSync(join(src, 'site.css'), 'h1 { color: red }');
    writeFileSync(join(src, 'index.html'), `<link rel="stylesheet" href="${pathToFileURL(join(src, 'site.css')).href}">`);
    expect(saveSiteFixture(src, out).status).toBe('saved');
    expect(loadSiteFixture(out).document.styleSheets[0]?.cssRules[0]?.cssText).toContain('red');
    const outside = pathToFileURL(join(root, 'outside.png')).href;
    writeFileSync(join(root, 'outside.png'), 'image');
    writeFileSync(join(src, 'index.html'), `<img src="${outside}">`);
    const rejected = saveSiteFixture(src, join(root, 'out2'));
    expect(rejected.status).toBe('rejected');
    if (rejected.status === 'rejected') expect(rejected.references).toContain(outside);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
