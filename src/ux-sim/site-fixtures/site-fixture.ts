import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { loadSimKitPolicy } from '../simkit/policy.js';

type Entry = { file: string; bytes: number; sha256: string };
type Manifest = { files: Entry[]; bytes: number };

/** A fixture is inert: executable documents and references outside the pack are refused. */
export function saveSiteFixture(srcDir: string, outDir: string) {
  const policy = loadSimKitPolicy().siteFixture;
  const input = resolve(srcDir), output = resolve(outDir);
  const reject = (reason: string, references: string[] = []) => ({ status: 'rejected' as const, reason, references, input, policy, next: 'Remove the listed references or reduce the asset pack and retry.' });
  if (output === input || output.startsWith(input + sep) || existsSync(output)) return reject('output must be a new directory outside the input');
  const files = new Map<string, Buffer>();
  let bytes = 0;
  function walk(dir: string) {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`symbolic link: ${relative(input, path)}`);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) {
        if (bytes + stat.size > policy.maxBytes) throw new Error(`pack bytes exceed max_bytes ${policy.maxBytes}`);
        const fd = openSync(path, 'r');
        try {
          if (!fstatSync(fd).isFile()) throw new Error(`unsupported file: ${path}`);
          const chunks: Buffer[] = [];
          while (true) {
            const chunk = Buffer.allocUnsafe(Math.min(65536, policy.maxBytes - bytes + 1));
            const count = readSync(fd, chunk, 0, chunk.length, null);
            if (!count) break;
            bytes += count;
            if (bytes > policy.maxBytes) throw new Error(`pack bytes exceed max_bytes ${policy.maxBytes}`);
            chunks.push(chunk.subarray(0, count));
          }
          files.set(relative(input, path).split(sep).join('/'), Buffer.concat(chunks));
        } finally { closeSync(fd); }
      }
      else throw new Error(`unsupported file: ${relative(input, path)}`);
    }
  }
  try { walk(input); } catch (e) { return reject(String(e)); }
  if (!files.has('index.html') || files.has('manifest.json')) return reject('index.html required and manifest.json reserved');
  const references = new Set<string>();
  function check(raw: string, base: string): string {
    const value = raw.trim();
    if (!value || value.startsWith('#')) return raw;
    const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1]?.toLowerCase();
    let dest: string;
    if (scheme) {
      if (!policy.schemes.includes(scheme)) { references.add(value); return raw; }
      if (scheme === 'data') {
        if (/^data:(?:text\/html|image\/svg\+xml|text\/css)/i.test(value)) references.add(value);
        return raw;
      }
      if (scheme !== 'file') { references.add(value); return raw; }
      try { dest = fileURLToPath(value); } catch { references.add(value); return raw; }
    } else {
      if (value.startsWith('//') || value.startsWith('/') || value.includes('\\')) { references.add(value); return raw; }
      let path: string;
      try { path = decodeURIComponent(value.split(/[?#]/, 1)[0]!); } catch { references.add(value); return raw; }
      dest = resolve(input, dirname(base), path);
    }
    if (!dest.startsWith(input + sep) || !files.has(relative(input, dest).split(sep).join('/'))) {
      references.add(value); return raw;
    }
    return scheme === 'file' ? relative(resolve(input, dirname(base)), dest).split(sep).map(encodeURIComponent).join('/') : raw;
  }
  function css(text: string, base: string) {
    if (/\\|\/\*/.test(text)) references.add(`unsupported CSS syntax: ${base}`);
    return text.replace(/url\(\s*(['"]?)(.*?)\1\s*\)|@import\s+(['"])(.*?)\3/gi,
      (match, quote, url, importQuote, imported) => {
        const original = url ?? imported ?? '';
        const checked = check(original, base);
        return checked === original ? match : match.replace(original, checked);
      });
  }
  for (const [name, data] of files) {
    if (/\.css$/i.test(name)) files.set(name, Buffer.from(css(data.toString('utf8'), name)));
    if (/\.html?$/i.test(name)) {
      const dom = new JSDOM(data.toString('utf8'));
      for (const el of dom.window.document.querySelectorAll('*')) {
        if (['SCRIPT', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'BASE', 'META'].includes(el.tagName)) references.add(`unsupported element: ${el.tagName}`);
        for (const attr of Array.from(el.attributes)) {
          const key = attr.name.toLowerCase();
          if (key.startsWith('on') || key === 'srcset' || key === 'srcdoc') references.add(`unsupported attribute: ${key}`);
          else if (['src', 'href', 'poster', 'action', 'formaction', 'data', 'xlink:href'].includes(key)) el.setAttribute(attr.name, check(attr.value, name));
          else if (key === 'style') el.setAttribute(attr.name, css(attr.value, name));
        }
        if (el.tagName === 'LINK' && el.getAttribute('rel')?.split(/[\t\n\f\r ]+/).some(token => token.toLowerCase() === 'stylesheet')) {
          const href = el.getAttribute('href')?.trim();
          if (href && /^data:/i.test(href)) references.add(href);
        }
        if (el.tagName === 'STYLE') el.textContent = css(el.textContent ?? '', name);
      }
      files.set(name, Buffer.from(dom.serialize()));
      dom.window.close();
    }
    if (/\.svg$/i.test(name)) references.add(`unsupported active asset: ${name}`);
  }
  if (references.size) return reject('references cannot be made network-zero', [...references].sort());
  bytes = [...files.values()].reduce((n, content) => n + content.length, 0);
  if (bytes > policy.maxBytes) return reject(`pack bytes exceed max_bytes ${policy.maxBytes}`);
  const manifest: Manifest = { bytes, files: [...files].map(([file, content]) => ({ file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') })) };
  mkdirSync(output, { recursive: true });
  for (const [file, content] of files) { const dest = join(output, file); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, content); }
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { status: 'saved' as const, reason: 'network-zero asset pack', input, output, policy, manifest, next: 'Load the saved fixture.' };
}

export function loadSiteFixture(dir: string) {
  const root = resolve(dir);
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as Manifest;
  const verified = new Map<string, Buffer>();
  for (const entry of manifest.files) {
    const path = resolve(root, entry.file);
    if (!path.startsWith(root + sep) || relative(root, path).split(sep).join('/') !== entry.file || verified.has(entry.file)) throw new Error('invalid manifest path');
    const data = readFileSync(path);
    if (data.length !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256) throw new Error(`fixture integrity mismatch: ${entry.file}`);
    verified.set(entry.file, data);
  }
  const html = verified.get('index.html');
  if (!html) throw new Error('manifest missing index.html');
  const dom = new JSDOM(html.toString('utf8'));
  for (const link of Array.from(dom.window.document.querySelectorAll('link[rel][href]'))) {
    if (!link.getAttribute('rel')!.split(/[\t\n\f\r ]+/).some(token => token.toLowerCase() === 'stylesheet')) continue;
    const href = link.getAttribute('href')!;
    if (/^[a-z][a-z\d+.-]*:/i.test(href.trim())) throw new Error(`unsupported stylesheet reference: ${href}`);
    const cssPath = resolve(root, decodeURIComponent(href.split(/[?#]/, 1)[0]!));
    if (!cssPath.startsWith(root + sep)) throw new Error('invalid stylesheet path');
    const style = dom.window.document.createElement('style');
    const cssData = verified.get(relative(root, cssPath).split(sep).join('/'));
    if (!cssData) throw new Error(`manifest missing stylesheet: ${href}`);
    style.textContent = cssData.toString('utf8');
    link.replaceWith(style);
  }
  return { status: 'loaded' as const, reason: 'manifest verified', input: root, manifest, document: dom.window.document, next: 'Use the loaded document.' };
}

export function handleSiteFixtureEvent(event: { type: string; dir: string }) {
  if (event.type !== 'sim.fixture.site-saved') return { status: 'ignored' as const, reason: 'unsupported event', input: event, next: 'Send sim.fixture.site-saved.' };
  return loadSiteFixture(event.dir);
}
