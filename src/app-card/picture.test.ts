import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { handleMyApps } from './routes.js';
import { routeRequest } from '../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../nexus/api/admin-dev-proxy.js';

test('each retained preview version offers a wide and phone picture', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-picture-'));
  try {
    const pages = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    pages.save('booking', 'Booking', '<html><h1>Live</h1></html>');
    const sources = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }),
      changePage: async ({ sentence }: { sentence: string; page: string }) => `<html><h1>${sentence}</h1></html>` };
    for (const sentence of ['Booking one', 'Booking two', 'Booking three']) {
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sentence }),
      }), sources);
      expect(response.status).toBe(201);
    }
    const credential = crypto.randomUUID();
    const options = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root } as never;
    for (const query of ['v=../1&size=wide', 'v=1&size=other', 'v=1&v=2&size=wide', 'size=wide']) {
      expect((await handleMyApps(new Request(`http://localhost/v1/my-apps/page%3Abooking/picture?${query}`), sources)).status).toBe(400);
    }
    expect((await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Abooking/picture?v=999&size=wide'), sources)).status).toBe(404);
    const observations: string[] = [];
    for (const version of [3, 4]) {
      const preview = await routeRequest(new Request(`http://localhost/v1/instant-apps/booking?v=${version}`, {
        headers: { authorization: `Bearer ${credential}` },
      }), options, {} as never, null, createDevProxyRuntimeRef());
      expect(preview?.status, `expected version ${version} preview to answer; observed HTTP ${preview?.status}`).toBe(200);
      const page = await preview!.json() as { page: string };
      expect(page.page).toContain(version === 3 ? 'Booking two' : 'Booking three');
      for (const size of ['wide', 'phone']) {
        const response = await handleMyApps(new Request(`http://localhost/v1/my-apps/page%3Abooking/picture?v=${version}&size=${size}`), sources);
        const type = response.headers.get('content-type') ?? '';
        const bytes = (await response.arrayBuffer()).byteLength;
        if (response.status !== 200 || !type.startsWith('image/') || bytes === 0) {
          observations.push(`version ${version} ${size}: expected nonempty image HTTP 200; observed HTTP ${response.status}, type ${type}, bytes ${bytes}`);
        }
      }
    }
    expect(observations, observations.join('\n')).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('version retention removes evicted pictures with the page', async () => {
  const { writeFileSync, existsSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'app-picture-retention-'));
  try {
    const store = createInstantAppStore(root, { pageBytes: 4096, versions: 2 });
    store.save('booking', 'Booking', '<html>one</html>');
    for (const size of ['wide', 'phone']) writeFileSync(join(root, 'booking', `v1.${size}.png`), 'old');
    store.save('booking', 'Booking', '<html>two</html>');
    store.save('booking', 'Booking', '<html>three</html>');
    for (const size of ['wide', 'phone']) expect(existsSync(join(root, 'booking', `v1.${size}.png`))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
