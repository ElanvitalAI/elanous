import { expect, test } from 'bun:test';
import { capturePreviewPictures } from './picture.js';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVersionPreviewManager, saveVersionPreviewSnapshot } from '../nexus/apps/app-version-preview.js';
import { fingerprintAppSourceDirectory } from '../nexus/apps/app-source-snapshot.js';

test('release bundle captures a preview using the installed browser dependency', async () => {
  const root = mkdtempSync(join(tmpdir(), 'picture-bundle-'));
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('<h1>Bundled preview</h1>', { headers: { 'content-type': 'text/html' } }) });
  try {
    symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, 'picture.ts')], outdir: root, target: 'bun' });
    expect(build.success).toBe(true);
    const bundled = await import(join(root, 'picture.js'));
    // source: #65842 — same bounded preview fixture as the capture tests below.
    const pictures = await bundled.capturePreviewPictures(`http://127.0.0.1:${server.port}/`, { timeoutMs: 1000, maxBytes: 1_000_000 });
    expect(Buffer.from(pictures.wide.bytes).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(Buffer.from(pictures.phone.bytes).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  } finally { server.stop(true); rmSync(root, { recursive: true, force: true }); }
// source: #65842 — browser launch and two viewport captures.
}, 30_000);

// 출처: 내부 문서 `APP-BUILD-FROM-WORDS` — inspect PNG viewport dimensions.
const sizeOf = (bytes: Uint8Array) => {
  const buffer = Buffer.from(bytes);
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
};

test('captures both viewport widths, version differences and a slow-loading mark', async () => {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/pending') return new Promise<Response>(() => {});
    return new Response(`<html><body><h1>${url.searchParams.get('v') === '3' ? 'Third version' : 'Fourth version'}</h1>${url.searchParams.has('slow') ? '<img src="/pending">' : ''}</body></html>`, { headers: { 'content-type': 'text/html' } });
  } });
  try {
    const address = `http://127.0.0.1:${server.port}/`;
    // 출처: 내부 문서 `APP-BUILD-FROM-WORDS` — bounded test fixture for both capture sizes.
    const options = { timeoutMs: 1000, maxBytes: 1_000_000 };
    const third = await capturePreviewPictures(`${address}?v=3`, options);
    const fourth = await capturePreviewPictures(`${address}?v=4`, options);
    expect(sizeOf(third.wide.bytes)).toEqual([1280, 800]);
    expect(sizeOf(third.phone.bytes)).toEqual([390, 844]);
    expect(third.wide.takenWhileLoading).toBe(false);
    expect(Buffer.from(third.wide.bytes).equals(Buffer.from(fourth.wide.bytes))).toBe(false);
    expect(Buffer.from(third.phone.bytes).equals(Buffer.from(fourth.phone.bytes))).toBe(false);
    const slow = await capturePreviewPictures(`${address}?slow`, options);
    expect(slow.wide.takenWhileLoading).toBe(true);
    expect(slow.phone.takenWhileLoading).toBe(true);
  } finally { server.stop(true); }
}, 30_000);

test('visits the first page of a retained version preview', async () => {
  const root = mkdtempSync(join(process.cwd(), '.preview-picture-test-'));
  const source = join(root, 'source');
  mkdirSync(join(source, 'out'), { recursive: true });
  writeFileSync(join(source, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend: { kind: static-export, out: out }\nroles: { owner: { via: nexus-session } }\n');
  writeFileSync(join(source, 'out', 'index.html'), '<h1>Retained first page</h1>');
  const fingerprint = fingerprintAppSourceDirectory(source);
  let firstPageVisits = 0;
  const manager = createVersionPreviewManager(root, { listen: async host => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async request => {
      if (new URL(request.url).pathname === '/') firstPageVisits++;
      return await host.handle(request) ?? new Response('Not Found', { status: 404 });
    } });
    return { url: `http://127.0.0.1:${server.port}/`, stop: () => server.stop(true) };
  } });
  try {
    await saveVersionPreviewSnapshot('notes', fingerprint, source, root);
    const { previewUrl } = await manager.open('notes', fingerprint);
    // 출처: 내부 문서 `APP-BUILD-FROM-WORDS` — bounded visit to a version preview.
    await capturePreviewPictures(previewUrl, { timeoutMs: 1000, maxBytes: 1_000_000, versionPreviewBootstrap: true });
    expect(firstPageVisits).toBe(2);
  } finally { manager.close(); rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('does not follow page-initiated navigation past the first page', async () => {
  let privateVisits = 0;
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/private') { privateVisits++; return new Response('<h1>Private page</h1>'); }
    if (path === '/pending') return new Promise<Response>(() => {});
    return new Response('<h1>Sign in</h1><img src="/pending"><script>setTimeout(() => location.href = "/private", 100)</script>', { headers: { 'content-type': 'text/html' } });
  } });
  try {
    await capturePreviewPictures(`http://127.0.0.1:${server.port}/`, { timeoutMs: 1000, maxBytes: 1_000_000 });
    expect(privateVisits).toBe(0);
  } finally { server.stop(true); }
}, 30_000);

test('rejects non-web addresses, failed previews and pictures above the limit', async () => {
  await expect(capturePreviewPictures('file:///tmp/app.html', { timeoutMs: 1000, maxBytes: 1_000_000 })).rejects.toThrow('invalid preview address');
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/never') return new Promise<Response>(() => {});
    return path === '/missing' ? new Response('not found', { status: 404 }) : new Response('<h1>Picture</h1>', { headers: { 'content-type': 'text/html' } });
  } });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    await expect(capturePreviewPictures(`${base}/missing`, { timeoutMs: 1000, maxBytes: 1_000_000 })).rejects.toThrow('preview returned HTTP 404');
    await expect(capturePreviewPictures(`${base}/never`, { timeoutMs: 1000, maxBytes: 1_000_000 })).rejects.toThrow('Timeout');
    await expect(capturePreviewPictures(base, { timeoutMs: 1000, maxBytes: 1 })).rejects.toThrow('preview picture exceeds 1 bytes');
  } finally { server.stop(true); }
}, 30_000);
