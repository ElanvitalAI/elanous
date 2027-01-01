import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { routeRequest } from './http-server.js';
import { NexusEventBus } from './event-bus.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { earlierBuildFile, isHashedBuildFile, keepRule, neverKept } from './static-keep.js';

const root = mkdtempSync(join(tmpdir(), 'static-keep-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const HASHED = '_next/static/chunks/1a-0123456789abcdef.js';
const out = join(root, 'out');
for (const dir of ['hq', 'fonts', 'icons', '_next/static/chunks', '_next/static/build-id']) mkdirSync(join(out, dir), { recursive: true });
writeFileSync(join(out, 'hq/index.html'), `<html><head></head><body>${'<p>hq</p>'.repeat(400)}</body></html>`);
writeFileSync(join(out, 'hq/index.txt'), 'x'.repeat(4_000));
writeFileSync(join(out, HASHED), 'let a=1;\n'.repeat(1_000));
writeFileSync(join(out, '_next/static/build-id/_buildManifest.js'), 'self.x=1');
writeFileSync(join(out, 'fonts/a.ttf'), 'f'.repeat(9_000));
writeFileSync(join(out, 'fonts/a.woff2'), 'f'.repeat(9_000));
writeFileSync(join(out, 'icons/a.png'), 'p'.repeat(9_000));

const state = createNexusState({ nexusVersion: 'test', phase: 'static-keep' });
const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), staticDir: out, metaApi: { bearerToken: 'secret' } } as never;
const get = async (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  (await routeRequest(new Request(`http://127.0.0.1:31415${path}`, { method, headers }), opts, {} as never, null, createDevProxyRuntimeRef()))!;
const gzip = { 'accept-encoding': 'gzip, deflate, br' };

test('only a name with sixteen hex digits of its content is kept long', () => {
  for (const name of ['main-app-0123456789abcdef.js', '1234.0123456789abcdef.js', '0123456789abcdef.css']) expect([name, isHashedBuildFile(`/app/_next/static/chunks/${name}`)]).toEqual([name, true]);
  expect(isHashedBuildFile('/app/_next/static/media/PretendardVariable.ff840cfe.woff2')).toBe(true);
  for (const path of ['/app/_next/static/media/PretendardVariable.woff2', '/app/_next/static/chunks/a.ff840cfe.js', '/app/fonts/a.ff840cfe.woff2']) expect([path, isHashedBuildFile(path)]).toEqual([path, false]);
  expect(isHashedBuildFile('/app/_next/static/media/22a5144ee8d83bca-s.p.woff2')).toBe(true);
  for (const path of ['/app/_next/static/0123456789abcdef-id/_buildManifest.js', '/app/_next/static/chunks/main.js', '/app/fonts/0123456789abcdef.ttf', '/app/chat/0123456789abcdef.js'])
    expect([path, isHashedBuildFile(path)]).toEqual([path, false]);
  expect(keepRule('/app/_next/static/chunks/0123456789abcdef.html', 'text/html; charset=utf-8')).toBe('no-store');
});

test('the HQ screen opens as before; pages, their data and «not here» are never kept', async () => {
  const page = await get('/app/hq/', gzip);
  expect([page.status, page.headers.get('cache-control'), page.headers.get('content-encoding'), page.headers.get('etag')]).toEqual([200, 'no-store', 'gzip', null]);
  expect(page.headers.get('vary')).toContain('Accept-Encoding');
  const html = gunzipSync(new Uint8Array(await page.arrayBuffer())).toString();
  expect(html).toContain('<p>hq</p>');
  expect(html).toContain('elanous-app-frame-guard');
  expect(await (await get('/app/hq/')).text()).toBe(html); // a program that cannot unpack still reads it
  expect((await get('/app/hq/index.txt')).headers.get('cache-control')).toBe('no-store');
  const none = await get('/app/_next/static/chunks/fedcba9876543210.js', gzip);
  expect([none.status, none.headers.get('cache-control')]).toEqual([404, 'no-store']);
});

test('build files a year, the rest asked about, packed ones not packed again', async () => {
  const js = await get(`/app/${HASHED}`, gzip);
  expect([js.headers.get('cache-control'), js.headers.get('content-encoding')]).toEqual(['public, max-age=31536000, immutable', 'gzip']);
  const seen: Array<[string, string | null, string | null]> = [];
  for (const path of ['fonts/a.ttf', 'fonts/a.woff2', 'icons/a.png', '_next/static/build-id/_buildManifest.js']) {
    const r = await get(`/app/${path}`, gzip); seen.push([path, r.headers.get('cache-control'), r.headers.get('content-encoding')]);
  }
  expect(seen).toEqual([['fonts/a.ttf', 'no-cache', 'gzip'], ['fonts/a.woff2', 'no-cache', null], ['icons/a.png', 'no-cache', null], ['_next/static/build-id/_buildManifest.js', 'no-cache', null]]);
  expect((await get('/app/fonts/a.ttf', { 'accept-encoding': 'gzip;q=0, br' })).headers.get('content-encoding')).toBeNull();
});

test('an unchanged typeface answers without its body, a changed one with the new body', async () => {
  const tag = (await get('/app/fonts/a.ttf')).headers.get('etag')!;
  const same = await get('/app/fonts/a.ttf', { ...gzip, 'if-none-match': tag });
  expect([same.status, (await same.arrayBuffer()).byteLength, same.headers.get('etag')]).toEqual([304, 0, tag]);
  writeFileSync(join(out, 'fonts/a.ttf'), 'g'.repeat(9_001));
  const changed = await get('/app/fonts/a.ttf', { 'if-none-match': tag });
  expect([changed.status, (await changed.text())[0]]).toEqual([200, 'g']);
});

test('behind a sign-in nothing is kept, not even a build file', async () => {
  const js = neverKept(await get(`/app/${HASHED}`));
  expect([js.headers.get('cache-control'), js.headers.get('etag')]).toEqual(['private, no-store', null]);
});

test('an earlier build gives only its own build files, never something outside it', () => {
  const builds = join(root, 'app/.pwa-generations');
  for (const name of ['old', 'now']) mkdirSync(join(builds, name, '_next/static/chunks'), { recursive: true });
  writeFileSync(join(builds, 'old', HASHED), 'old');
  writeFileSync(join(builds, 'old/index.html'), 'old page');
  writeFileSync(join(root, 'secret'), 'secret');
  symlinkSync(join(root, 'secret'), join(builds, 'old/_next/static/chunks/fedcba9876543210.js'));
  symlinkSync('.pwa-generations/now', join(root, 'app/out'));
  const find = (path: string) => earlierBuildFile(path, join(root, 'app/out'));
  expect(find(`/app/${HASHED}`)).toEndWith(`old/${HASHED}`);
  for (const path of ['/app/index.html', '/app/_next/static/chunks/fedcba9876543210.js', '/app/_next/static/../../0123456789abcdef.js', '/app/_next/static/%2e%2e/0123456789abcdef.js'])
    expect([path, find(path)]).toEqual([path, undefined]);
  // `out` is pointed at a third build while the server runs: the second one is an earlier build now.
  mkdirSync(join(builds, 'third'), { recursive: true });
  writeFileSync(join(builds, 'now/_next/static/chunks/aaaaaaaaaaaaaaaa.js'), 'now');
  rmSync(join(root, 'app/out'));
  symlinkSync('.pwa-generations/third', join(root, 'app/out'));
  expect(find('/app/_next/static/chunks/aaaaaaaaaaaaaaaa.js')).toEndWith('now/_next/static/chunks/aaaaaaaaaaaaaaaa.js');
});
