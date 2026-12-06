import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppCatalogStore, handleAppCatalog } from './app-catalog.js';

const roots: string[] = [];
const root = () => { const r = mkdtempSync(join(tmpdir(), 'app-catalog-')); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const manifest = { id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor', description: 'Take a photo.', permissions: ['camera'], entry: 'https://photo-booth--kd.elanous.app/' };

test('GET lists the three rows; POST run asks consent, then installs; unknown app 404; wrong method 405', async () => {
  const r = root();
  createAppCatalogStore(r).publishToSpace({ space: 'kd-class', spaceName: 'KD class', manifest });
  const list = await (await handleAppCatalog(new Request('http://d/v1/apps/catalog?q=booth'), r)).json() as { rows: Array<{ id: string; apps: unknown[] }> };
  expect(list.rows.map((x) => [x.id, x.apps.length])).toEqual([['mine', 0], ['space', 1], ['market', 0]]);
  const post = (id: string, body: unknown) => handleAppCatalog(new Request(`http://d/v1/apps/catalog/${id}/run`, { method: 'POST', body: JSON.stringify(body) }), r);
  const ask = await post('photo-booth', {});
  const key = `1.0.0|${manifest.entry}|camera`;
  expect([ask.status, await ask.json()]).toEqual([409, { error: 'consent-required', consent: 'Uses: camera', permissions: ['camera'], consentKey: key }]);
  // `true` (or a line the person did not see) is not an agreement.
  expect((await post('photo-booth', { accept: true })).status).toBe(409);
  // Re-published with another permission between the confirm and the click: asks again with the new line.
  createAppCatalogStore(r).publishToSpace({ space: 'kd-class', manifest: { ...manifest, permissions: ['camera', 'microphone'] } });
  const again = await post('photo-booth', { accept: key });
  expect([again.status, ((await again.json()) as { consent: string }).consent]).toEqual([409, 'Uses: camera, microphone']);
  createAppCatalogStore(r).publishToSpace({ space: 'kd-class', manifest });
  const ok = await post('photo-booth', { accept: key });
  const body = await ok.json() as { firstRun: boolean; open: unknown };
  expect([ok.status, body.firstRun, body.open]).toEqual([200, true, { id: 'photo-booth', name: 'Photo Booth', icon: '📸', entry: manifest.entry }]);
  expect((await post('photo-booth', {})).status).toBe(200);
  expect((await post('nope', {})).status).toBe(404);
  expect((await handleAppCatalog(new Request('http://d/v1/apps/catalog', { method: 'DELETE' }), r)).status).toBe(405);
  expect((await handleAppCatalog(new Request('http://d/v1/apps/catalog/photo-booth/run'), r)).status).toBe(405);
});

test('an installed list that does not read is never overwritten: the run says so', async () => {
  const r = root();
  const store = createAppCatalogStore(r);
  store.listInMarket({ manifest: { ...manifest, permissions: [] } });
  const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
  mkdirSync(join(r, 'app-catalog'), { recursive: true });
  writeFileSync(join(r, 'app-catalog', 'installed.json'), '{ broken');
  const res = await handleAppCatalog(new Request('http://d/v1/apps/catalog/photo-booth/run', { method: 'POST', body: '{}' }), r);
  expect([res.status, readFileSync(join(r, 'app-catalog', 'installed.json'), 'utf8')]).toEqual([503, '{ broken']);
  // One bad record among good ones: the same — nothing is written back.
  const mixed = JSON.stringify({ apps: [{ id: 'timer', from: 'market', manifest: { ...manifest, id: 'timer', permissions: [] } }, { id: 'old', manifest: { id: 'old' } }] });
  writeFileSync(join(r, 'app-catalog', 'installed.json'), mixed);
  const again = await handleAppCatalog(new Request('http://d/v1/apps/catalog/photo-booth/run', { method: 'POST', body: '{}' }), r);
  expect([again.status, readFileSync(join(r, 'app-catalog', 'installed.json'), 'utf8')]).toEqual([503, mixed]);
});

test('an unreadable listing is skipped, not served', () => {
  const r = root();
  const store = createAppCatalogStore(r);
  expect(store.publishToSpace({ space: '../x', manifest }).ok).toBe(false);
  expect(store.listInMarket({ manifest: { ...manifest, entry: 'file:///etc/passwd' } }).ok).toBe(false);
  expect(store.rows('').flatMap((x) => x.apps)).toEqual([]);
});

test('Run makes no outbound request: the daemon never fetches an app\'s entry (no SSRF before consent)', async () => {
  const r = root();
  createAppCatalogStore(r).listInMarket({ manifest: { ...manifest, permissions: [] } });
  const original = globalThis.fetch;
  const called: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => { called.push(String(input)); return new Response('no'); }) as typeof fetch;
  try {
    const res = await handleAppCatalog(new Request('http://d/v1/apps/catalog/photo-booth/run', { method: 'POST', body: '{}' }), r);
    expect([res.status, called]).toEqual([200, []]);
  } finally { globalThis.fetch = original; }
  // A private or metadata address never gets into the catalogue to begin with.
  expect(createAppCatalogStore(r).listInMarket({ manifest: { ...manifest, id: 'meta', entry: 'https://169.254.169.254/' } }).ok).toBe(false);
});
