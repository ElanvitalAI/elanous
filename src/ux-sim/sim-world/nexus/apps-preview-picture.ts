import { strictEqual, notDeepStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { discoverChromeBinary } from '../../../browser-cdp/client.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { capturePreviewPictures } from '../../../app-card/picture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PREVIEW-PICTURE',
  title: 'Each version has a picture at both widths',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'app-preview-picture');
    mkdirSync(root, { recursive: true });
    const originalBrowser = process.env.ELANOUS_CHROME_BIN;
    // The simulator already isolates the fixture browser; nested Chrome sandboxes can fail on macOS and Linux.
    // This wrapper is restricted to this synthetic scene and is never used for product previews.
    if ((process.platform === 'darwin' || process.platform === 'linux') && process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED === '1') {
      const browser = discoverChromeBinary() ?? Bun.which('chromium');
      if (!browser) throw new Error('expected a browser for the picture scene; observed none');
      const wrapper = join(root, 'fixture-browser');
      const quoted = `'${browser.replaceAll("'", "'\\''")}'`;
      writeFileSync(wrapper, `#!/bin/sh\nexec ${quoted} --no-sandbox "$@"\n`, { mode: 0o700 });
      process.env.ELANOUS_CHROME_BIN = wrapper;
    }
    const pages = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    for (const title of ['First', 'Second', 'Third', 'Fourth']) {
      const saved = pages.save('booking', 'Booking', `<html><body><h1>${title}</h1></body></html>`);
      strictEqual(saved.ok, true, `expected ${title} version to be saved; observed ${JSON.stringify(saved)}`);
    }
    mkdirSync(join(root, 'hosted'), { recursive: true });
    const host = loadNexusAppHost(join(root, 'hosted')).appHost;
    try {
    const credential = crypto.randomUUID();
    const options = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root,
      appHost: host, appLifecycleSnapshots: () => [] } as never;
    const get = (path: string) => routeRequest(new Request(`http://localhost${path}`, {
      headers: { authorization: `Bearer ${credential}` },
    }), options, {} as never, null, createDevProxyRuntimeRef());
    const pictures = new Map<string, Uint8Array>();
    for (const [version, headline] of [[3, 'Third'], [4, 'Fourth']] as const) {
      const preview = await get(`/v1/instant-apps/booking?v=${version}`);
      strictEqual(preview?.status, 200, `version ${version}: expected preview HTTP 200; observed ${preview?.status}`);
      const page = await preview!.json() as { page: string };
      strictEqual(page.page.includes(headline), true, `version ${version}: expected headline ${headline}; observed ${page.page}`);
      for (const size of ['wide', 'phone'] as const) {
        const response = await get(`/v1/my-apps/page%3Abooking/picture?v=${version}&size=${size}`);
        strictEqual(response?.status, 200, `version ${version} ${size}: expected picture HTTP 200; observed ${response?.status}`);
        const type = response!.headers.get('content-type');
        strictEqual(type, 'image/png', `version ${version} ${size}: expected image/png; observed ${type}`);
        const data = new Uint8Array(await response!.arrayBuffer());
        strictEqual(data.length > 24, true, `version ${version} ${size}: expected PNG bytes; observed ${data.length} bytes`);
        const signature = Buffer.from(data.subarray(0, 8)).toString('hex');
        strictEqual(signature, '89504e470d0a1a0a', `version ${version} ${size}: expected PNG signature; observed ${signature}`);
        const width = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(16);
        const height = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(20);
        strictEqual(size === 'phone' ? width > 0 && width < 640 : width >= 640, true,
          `version ${version} ${size}: expected ${size === 'phone' ? 'phone' : 'wide'} width; observed ${width}×${height}`);
        strictEqual(height > 0, true, `version ${version} ${size}: expected positive image height; observed ${height}`);
        pictures.set(`${version}-${size}`, data);
      }
    }
    for (const size of ['wide', 'phone']) notDeepStrictEqual(pictures.get(`3-${size}`), pictures.get(`4-${size}`), `${size}: expected different versions to have different pictures`);
    ctx.recorder.event('version-pictures', { versions: [3, 4], sizes: ['wide', 'phone'] });

    // The document commits immediately, but its same-origin image does not finish
    // loading before the capture deadline. Both widths must still yield pictures.
    const slowServer = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      if (new URL(request.url).pathname === '/') return new Response('<html><body><h1>Slow preview</h1><img src="/slow"></body></html>', { headers: { 'content-type': 'text/html' } });
      await new Promise(resolve => setTimeout(resolve, 2000));
      return new Response('', { status: 404 });
    } });
    try {
      const slow = await capturePreviewPictures(`http://127.0.0.1:${slowServer.port}/`, { timeoutMs: 500, maxBytes: 2_000_000 });
      for (const size of ['wide', 'phone'] as const) {
        strictEqual(slow[size].takenWhileLoading, true, `${size}: expected picture marked as taken while loading`);
        strictEqual(Buffer.from(slow[size].bytes.subarray(0, 8)).toString('hex'), '89504e470d0a1a0a', `${size}: expected slow-load PNG`);
      }
      ctx.recorder.event('slow-load-pictures', { sizes: ['wide', 'phone'], takenWhileLoading: true });
    } finally { slowServer.stop(true); }
    return { ok: true };
    } finally { host.close(); if (originalBrowser === undefined) delete process.env.ELANOUS_CHROME_BIN; else process.env.ELANOUS_CHROME_BIN = originalBrowser; }
  },
}];
