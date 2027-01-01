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
  createAppCatalogStore(r).addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest });
  const list = await (await handleAppCatalog(new Request('http://d/v1/apps/catalog?q=booth'), r)).json() as { rows: Array<{ id: string; apps: unknown[] }> };
  expect(list.rows.map((x) => [x.id, x.apps.length])).toEqual([['mine', 0], ['shared', 1], ['market', 0]]);
  const post = (id: string, body: unknown) => handleAppCatalog(new Request(`http://d/v1/apps/catalog/${id}/run`, { method: 'POST', body: JSON.stringify(body) }), r);
  const ask = await post('photo-booth', {});
  const key = `1.0.0|${manifest.entry}|camera|https://relay.test|ELN-KDCL-ASS2`;
  expect([ask.status, await ask.json()]).toEqual([409, { error: 'consent-required', consent: 'Uses: camera', permissions: ['camera'], consentKey: key }]);
  // `true` (or a line the person did not see) is not an agreement.
  expect((await post('photo-booth', { accept: true })).status).toBe(409);
  // Re-published with another permission between the confirm and the click: asks again with the new line.
  createAppCatalogStore(r).addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest: { ...manifest, permissions: ['camera', 'microphone'] } });
  const again = await post('photo-booth', { accept: key });
  expect([again.status, ((await again.json()) as { consent: string }).consent]).toEqual([409, 'Uses: camera, microphone']);
  createAppCatalogStore(r).addShared({ via: { code: 'ELN-KDCL-ASS2', name: 'KD class' }, relay: 'https://relay.test', manifest });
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
  expect(store.addShared({ via: { code: 'ELN-AAAA-BBBB', name: 'x' }, relay: 'https://r.test', manifest: { ...manifest, permissions: ['root'] } }).ok).toBe(false);
  expect(store.listInMarket({ manifest: { ...manifest, entry: 'file:///etc/passwd' } }).ok).toBe(false);
  expect(store.rows('').flatMap((x) => x.apps)).toEqual([]);
});

test('an installed app shared again with a change: new devices ask again (the old app never runs) · the same devices update quietly', async () => {
  const r = root();
  const store = createAppCatalogStore(r);
  const via = { code: 'ELN-AAAA-BBBB', name: 'KD class' };
  store.addShared({ via, relay: 'https://r.test', manifest });
  const key = (m: typeof manifest & { version?: string }) => `${m.version ?? '1.0.0'}|${m.entry}|${[...m.permissions].sort().join(',')}|https://r.test|ELN-AAAA-BBBB`;
  expect(store.run('photo-booth', { accept: key(manifest) }).outcome).toBe('opened');
  // Same devices, new version → runs the new one with no question.
  store.addShared({ via, relay: 'https://r.test', manifest: { ...manifest, version: '1.1.0' } });
  const quiet = store.run('photo-booth', { accept: null });
  expect([quiet.outcome, store.installed()[0]?.manifest.version]).toEqual(['opened', '1.1.0']);
  // The microphone added → asks again with the new line; until then nothing runs and the installed app stays as it was.
  const wider = { ...manifest, version: '1.2.0', permissions: ['camera', 'microphone'] };
  store.addShared({ via, relay: 'https://r.test', manifest: wider });
  const asked = store.run('photo-booth', { accept: null });
  expect([asked.outcome, asked.outcome === 'consent-required' ? asked.consent : null, store.installed()[0]?.manifest.version]).toEqual(['consent-required', 'Uses: camera, microphone', '1.1.0']);
  const ok = store.run('photo-booth', { accept: key(wider) });
  expect([ok.outcome, store.installed()[0]?.manifest.version, store.installed()[0]?.grantedPermissions]).toEqual(['opened', '1.2.0', ['camera', 'microphone']]);
});

test('another person shares an app with the same id (no devices, a new address): it asks before running, never swaps silently', () => {
  const r = root();
  const store = createAppCatalogStore(r);
  const plain = { ...manifest, permissions: [] as string[] };
  store.addShared({ via: { code: 'ELN-AAAA-BBBB', name: 'KD class' }, relay: 'https://r.test', manifest: plain });
  expect(store.run('photo-booth', { accept: null }).outcome).toBe('opened');
  const other = { ...plain, publisher: 'Someone', entry: 'https://other.elanous.app/' };
  store.addShared({ via: { code: 'ELN-CCCC-DDDD', name: 'Someone' }, relay: 'https://r2.test', manifest: other });
  const asked = store.run('photo-booth', { accept: null });
  expect([asked.outcome, asked.outcome === 'consent-required' ? asked.consent : null, store.installed()[0]?.manifest.entry])
    .toEqual(['consent-required', 'Uses nothing on this computer.', plain.entry]);
  const ok = store.run('photo-booth', { accept: `1.0.0|${other.entry}||https://r2.test|ELN-CCCC-DDDD` });
  expect([ok.outcome, store.installed()[0]?.manifest.entry]).toEqual(['opened', other.entry]);
});

test('the same app (same id, address and devices) shared again by another person still asks before it runs', () => {
  const r = root();
  const store = createAppCatalogStore(r);
  const plain = { ...manifest, permissions: [] as string[] };
  store.addShared({ via: { code: 'ELN-AAAA-BBBB', name: 'KD class' }, relay: 'https://r.test', manifest: plain });
  expect(store.run('photo-booth', { accept: null }).outcome).toBe('opened');
  store.addShared({ via: { code: 'ELN-CCCC-DDDD', name: 'Someone' }, relay: 'https://r2.test', manifest: plain });
  expect(store.run('photo-booth', { accept: null }).outcome).toBe('consent-required');
  const ok = store.run('photo-booth', { accept: `1.0.0|${plain.entry}||https://r2.test|ELN-CCCC-DDDD` });
  expect([ok.outcome, store.installed()[0]?.via?.name]).toEqual(['opened', 'Someone']);
  // Asked once: the next run is one click again.
  expect(store.run('photo-booth', { accept: null }).outcome).toBe('opened');
});

test('a copied sharer name is not the same source: the share code decides, and an old agreement never covers a new source', () => {
  const r = root();
  const store = createAppCatalogStore(r);
  store.addShared({ via: { code: 'ELN-AAAA-BBBB', name: 'KD class' }, relay: 'https://r.test', manifest });
  const shownForA = `1.0.0|${manifest.entry}|camera|https://r.test|ELN-AAAA-BBBB`;
  expect(store.run('photo-booth', { accept: shownForA }).outcome).toBe('opened');
  // Same name, same manifest, another code (someone copied «demo class»): asks, and A's agreement does not open it.
  store.addShared({ via: { code: 'ELN-EEEE-FFFF', name: 'KD class' }, relay: 'https://evil.test', manifest });
  expect(store.run('photo-booth', { accept: null }).outcome).toBe('consent-required');
  expect(store.run('photo-booth', { accept: shownForA }).outcome).toBe('consent-required');
  expect(store.run('photo-booth', { accept: `1.0.0|${manifest.entry}|camera|https://evil.test|ELN-EEEE-FFFF` }).outcome).toBe('opened');
});

test('a new name or description only updates the installed app quietly', () => {
  const r = root();
  const store = createAppCatalogStore(r);
  const via = { code: 'ELN-AAAA-BBBB', name: 'KD class' };
  store.addShared({ via, relay: 'https://r.test', manifest });
  store.run('photo-booth', { accept: `1.0.0|${manifest.entry}|camera|https://r.test|ELN-AAAA-BBBB` });
  store.addShared({ via, relay: 'https://r.test', manifest: { ...manifest, name: 'Photo Booth Pro', description: 'Take two photos.' } });
  expect([store.run('photo-booth', { accept: null }).outcome, store.installed()[0]?.manifest.name]).toEqual(['opened', 'Photo Booth Pro']);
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

test('the same code from another relay is another source: it asks again (codes are minted per relay)', () => {
  const r = root();
  const store = createAppCatalogStore(r);
  store.addShared({ via: { code: 'ELN-AAAA-BBBB', name: 'KD class' }, relay: 'https://r.test', manifest });
  expect(store.run('photo-booth', { accept: `1.0.0|${manifest.entry}|camera|https://r.test|ELN-AAAA-BBBB` }).outcome).toBe('opened');
  store.addShared({ via: { code: 'ELN-AAAA-BBBB', name: 'KD class' }, relay: 'https://other-relay.test', manifest });
  expect(store.run('photo-booth', { accept: `1.0.0|${manifest.entry}|camera|https://r.test|ELN-AAAA-BBBB` }).outcome).toBe('consent-required');
  expect(store.run('photo-booth', { accept: `1.0.0|${manifest.entry}|camera|https://other-relay.test|ELN-AAAA-BBBB` }).outcome).toBe('opened');
});

test('a pasted link whose relay is this computer, a link-local or metadata address is refused before any request', async () => {
  const r = root();
  const asked: string[] = [];
  const deps = { fetch: async (url: string) => { asked.push(url); return new Response('{}', { status: 500 }); }, install: () => ({ id: '0b6f6c2e-5f7a-4a40-9d3a-2f1e8e7f0a11', name: 's' }) };
  for (const link of ['http://127.0.0.1:7461/g/ELN-2345-6789', 'https://localhost/g/ELN-2345-6789', 'http://169.254.169.254/g/ELN-2345-6789', 'https://[::1]/g/ELN-2345-6789', 'http://0.0.0.0/g/ELN-2345-6789', 'https://metadata.google.internal/g/ELN-2345-6789']) {
    const res = await handleAppCatalog(new Request('http://d/v1/apps/catalog/redeem', { method: 'POST', body: JSON.stringify({ input: link }) }), r, deps);
    expect([link, res.status, ((await res.json()) as { error: string }).error]).toEqual([link, 400, 'relay-not-allowed']);
  }
  expect(asked).toEqual([]);
  // A classroom LAN or tailnet relay is fine (the request goes out).
  await handleAppCatalog(new Request('http://d/v1/apps/catalog/redeem', { method: 'POST', body: JSON.stringify({ input: 'http://192.168.0.20:7461/g/ELN-2345-6789' }) }), r, deps);
  expect(asked).toEqual(['http://192.168.0.20:7461/v1/grant/redeem']);
});
