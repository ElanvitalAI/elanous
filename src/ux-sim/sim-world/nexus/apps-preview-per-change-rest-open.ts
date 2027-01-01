// Open a retained historical snapshot through Nexus and exercise its actual preview listener boundaries.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createObjectStore } from '../../../storage/object-store.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppSimulationRoute } from '../../../nexus/apps/app-simulation-route.js';
import { fingerprintAppSourceDirectory, restoreAppSourceSnapshot } from '../../../nexus/apps/app-source-snapshot.js';
import { saveVersionPreviewSnapshot, closeVersionPreviewManager } from '../../../nexus/apps/app-version-preview.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createRequire } from 'node:module';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PREVIEW-PER-CHANGE-REST-OPEN',
  title: 'Unavailable page versions never show live content',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'page-preview');
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    strictEqual(store.save('booking', 'Booking', '<html><body>old</body></html>').ok, true);
    strictEqual(store.save('booking', 'Booking', '<html><body>live</body></html>').ok, true);
    const credential = crypto.randomUUID();
    const opts = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root } as never;
    const get = (path: string) => routeRequest(new Request(`http://localhost${path}`, {
      headers: { authorization: `Bearer ${credential}` },
    }), opts, {} as never, null, createDevProxyRuntimeRef());
    const old = await get('/v1/instant-apps/booking?v=1');
    strictEqual(old?.status, 200);
    strictEqual((await old!.json() as { page: string }).page, '<html><body>old</body></html>');
    const invalid = await get('/v1/instant-apps/booking?v=0');
    strictEqual(invalid?.status, 404);
    deepStrictEqual(await invalid!.json(), { error: 'version-unavailable' });
    const missing = await get('/v1/instant-apps/booking?v=999');
    strictEqual(missing?.status, 404);
    deepStrictEqual(await missing!.json(), { error: 'version-unavailable' });
    // The shipped retention policy retires older page revisions on save, not by deleting a test fixture.
    const cap = instantAppsPolicy().versions;
    strictEqual(cap, 30);
    for (let n = 1; n <= 31; n++) strictEqual(store.save('retired', 'Retired', `<html><body>revision ${n}</body></html>`).ok, true);
    const retired = await get('/v1/instant-apps/retired?v=1');
    strictEqual(retired?.status, 404);
    deepStrictEqual(await retired!.json(), { error: 'version-unavailable' });
    const current = await get('/v1/instant-apps/retired');
    strictEqual(current?.status, 200);
    strictEqual((await current!.json() as { page: string }).page, '<html><body>revision 31</body></html>');
    const globalKeys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.fromEntries(globalKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const { JSDOM } = requirePwa('jsdom');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/app/apps/run/?app=retired&version=1', pretendToBeVisual: true });
    let renderRoot: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      for (const key of globalKeys.slice(0, -1)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
      Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
      const { act, createElement } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
      const client = { fetchResponse: (path: string, init?: RequestInit) => routeRequest(new Request(`http://localhost${path}`, { ...init, headers: { authorization: `Bearer ${credential}` } }), opts, {} as never, null, createDevProxyRuntimeRef()).then(response => response!),
        async fetchJson(path: string, init?: RequestInit) {
          const response = await this.fetchResponse(path, init);
          const body = await response.json() as { error?: string };
          if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
          return body;
        } };
      renderRoot = createRoot(dom.window.document.getElementById('root'));
      await act(async () => { renderRoot!.render(createElement(InstantAppView, { client, slug: 'retired', version: 1, linked: true })); });
      strictEqual(dom.window.document.querySelector('[role="alert"]')?.textContent.trim(), 'This version is unavailable. It may have been archived.', 'retired revision must show unavailable');
      strictEqual(dom.window.document.querySelector('iframe'), null);
      await act(async () => renderRoot!.unmount());
      renderRoot = undefined;
    } finally {
      if (renderRoot) renderRoot.unmount();
      dom.window.close();
      for (const key of globalKeys) { const descriptor = previous[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    }
    ctx.recorder.event('retired-page-version', { retired: 1, current: 31, result: 'unavailable' });
    const appRoot = join(root, 'hosted', 'booking');
    mkdirSync(join(appRoot, 'out'), { recursive: true });
    writeFileSync(join(appRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: booking\ntitle: Booking\nfrontend: { kind: static-export, out: out }\nroles: { public: { via: public-read } }\n');
    writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>hosted old</body></html>');
    mkdirSync(join(appRoot, 'out', 'v1', 'chat'), { recursive: true });
    mkdirSync(join(appRoot, 'out', 'v1', 'files'), { recursive: true });
    writeFileSync(join(appRoot, 'out', 'v1', 'chat', 'index.html'), '<html><body>simulated chat path</body></html>');
    writeFileSync(join(appRoot, 'out', 'v1', 'files', 'index.html'), '<html><body>simulated file path</body></html>');
    const simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
    try {
      const route = createAppSimulationRoute({ store: simulations, authorize: () => true, hasApp: () => true,
        publish: () => {}, appSourceRoot: () => appRoot, fingerprintApp: () => fingerprintAppSourceDirectory(appRoot),
        savePreviewSnapshot: (slug, fingerprint) => saveVersionPreviewSnapshot(slug, fingerprint, appRoot, root),
        runSimulation: () => ({ runId: 'run-one', events: [{ kind: 'app.sim.step', appId: 'booking', runId: 'run-one', ts: 1,
          data: { step: 'screen', message: 'ready', receiptId: 'receipt-one' } }], receipts: [{ id: 'receipt-one', appId: 'booking', runId: 'run-one', outcome: 'passed', summary: 'ready' }] }) });
      const response = await route(new Request('http://localhost/v1/apps/booking/simulations/run', { method: 'POST' }));
      strictEqual(response?.status, 200);
      const sourceFingerprint = fingerprintAppSourceDirectory(appRoot);
      const snapshotFingerprint = readFileSync(join(root, 'app-preview-snapshots', 'booking', sourceFingerprint), 'utf8');
      writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>hosted live</body></html>');
      const objects = createObjectStore({ provider: 'local', localDir: join(root, 'app-preview-objects'), bucket: '', publicBucket: '', prefix: '' });
      const restored = restoreAppSourceSnapshot({ appSlug: 'booking', deploymentId: sourceFingerprint, sourceRoot: root,
        expectedFingerprint: snapshotFingerprint, includeStaticExport: true, objectStore: objects, record: () => {} });
      strictEqual(readFileSync(join(restored.nextBuildInput.sourcePath, 'out', 'index.html'), 'utf8'), '<html><body>hosted old</body></html>');
      const lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
      const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'thumbnails'), bucket: '', publicBucket: '', prefix: '' });
      const versionsPath = join(root, 'versions.sqlite');
      const openVersions = () => createAppVersionStore({ databasePath: versionsPath, lifecycle, simulations, thumbnails });
      let liveHost: ReturnType<typeof loadNexusAppHost> | undefined;
      try {
        lifecycle.appendEvent(createAppLifecycleEvent({ appId: 'booking', action: 'simulated', environment: 'simulation', actor: 'system', outcome: 'succeeded',
          appVersion: 'old-v1', appFingerprint: sourceFingerprint, receiptId: 'receipt-one', runId: 'run-one' }, { id: () => 'event-one', now: () => new Date('2026-12-30T00:00:00Z') }));
        const legacyFingerprint = 'a'.repeat(64);
        lifecycle.appendEvent(createAppLifecycleEvent({ appId: 'booking', action: 'promoted', environment: 'live', actor: 'system', outcome: 'succeeded',
          appVersion: 'pre-retention', appFingerprint: legacyFingerprint, receiptId: 'receipt-legacy', runId: 'run-legacy' }, { id: () => 'event-legacy', now: () => new Date('2025-01-01T00:00:00Z') }));
        const thumbnailObjectKey = `apps/booking/versions/old-v1/${sourceFingerprint}/receipt-one.png`;
        thumbnails.put(thumbnailObjectKey, 'thumbnail');
        const legacyThumbnail = `apps/booking/versions/pre-retention/${legacyFingerprint}/receipt-legacy.png`;
        thumbnails.put(legacyThumbnail, 'thumbnail');
        const versions = openVersions();
        try {
          versions.checkpoint('booking', { eventId: 'event-one', trigger: 'edit', summary: 'Old page', thumbnailObjectKey });
          simulations.record({ runId: 'run-legacy', events: [{ kind: 'app.sim.step', appId: 'booking', runId: 'run-legacy', ts: 1,
            data: { step: 'screen', message: 'ready', receiptId: 'receipt-legacy' } }], receipts: [{ id: 'receipt-legacy', appId: 'booking', runId: 'run-legacy', outcome: 'passed', summary: 'ready', appFingerprint: legacyFingerprint }] });
          versions.checkpoint('booking', { eventId: 'event-legacy', trigger: 'deploy', summary: 'Older page', thumbnailObjectKey: legacyThumbnail });
        } finally { versions.close(); }
        const otherRoot = join(root, 'hosted', 'other');
        mkdirSync(join(otherRoot, 'out'), { recursive: true });
        writeFileSync(join(otherRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: other\ntitle: Other\nfrontend: { kind: static-export, out: out }\nroles: { public: { via: public-read } }\n');
        writeFileSync(join(otherRoot, 'out', 'index.html'), '<html><body>other app private screen</body></html>');
        liveHost = loadNexusAppHost(join(root, 'hosted'));
        deepStrictEqual(liveHost.issues, []);
        const historyOpts = { metaApi: { bearerToken: credential, noAuth: false }, appHost: liveHost.appHost,
          appVersionStore: openVersions, appVersionPreviewRoot: root } as never;
        const history = await routeRequest(new Request('http://localhost/v1/apps/booking/versions', { headers: { authorization: `Bearer ${credential}` } }), historyOpts, {} as never, null, createDevProxyRuntimeRef());
        strictEqual(history?.status, 200);
        const rows = (await history!.json() as { versions: Array<{ versionId: string; previewAvailability: string }> }).versions;
        strictEqual(rows.find(row => row.versionId === 'old-v1')?.previewAvailability, 'available');
        strictEqual(rows.find(row => row.versionId === 'pre-retention')?.previewAvailability, 'unavailable');
        const legacy = await routeRequest(new Request('http://localhost/v1/apps/booking/versions/pre-retention/preview?environment=live', { method: 'POST', headers: { authorization: `Bearer ${credential}` } }), historyOpts, {} as never, null, createDevProxyRuntimeRef());
        strictEqual(legacy?.status, 404);
        deepStrictEqual(await legacy!.json(), { error: 'preview-unavailable' });
        const open = await routeRequest(new Request('http://localhost/v1/apps/booking/versions/old-v1/preview?environment=simulation', { method: 'POST', headers: { authorization: `Bearer ${credential}` } }), historyOpts, {} as never, null, createDevProxyRuntimeRef());
        strictEqual(open?.status, 201);
        const { previewUrl, expiresAt } = await open!.json() as { previewUrl: string; expiresAt: string };
        const accept = await fetch(previewUrl, { redirect: 'manual' });
        strictEqual(accept.status, 200);
        const cookie = accept.headers.get('set-cookie')!.split(';')[0]!;
        const preview = await fetch(new URL('/', previewUrl), { headers: { cookie } });
        strictEqual(preview.status, 200);
        const html = await preview.text();
        strictEqual(html.includes('hosted old'), true);
        strictEqual(html.includes('hosted live'), false);
        strictEqual((await fetch(new URL('/v1/apps/other', previewUrl), { headers: { cookie } })).status, 404);
        strictEqual((await fetch(new URL('/v1/instant-apps/other', previewUrl), { headers: { cookie } })).status, 404);
        strictEqual((await fetch(new URL('/v1/chat', previewUrl), { headers: { cookie } })).status, 404, 'chat path refused');
        strictEqual((await fetch(new URL('/v1/files', previewUrl), { headers: { cookie } })).status, 404, 'file path refused');
        strictEqual((await fetch(new URL('/v1/files/private/notes.txt', previewUrl), { headers: { cookie } })).status, 404);
        strictEqual((await fetch(new URL('/__rpc/delete', previewUrl), { method: 'POST', headers: { cookie } })).status, 404);
        strictEqual((await fetch(new URL('/', previewUrl))).status, 404);
        const otherLive = await liveHost.appHost.handle(new Request('http://other.app.localhost/', { headers: { host: 'other.app.localhost' } }));
        strictEqual(otherLive?.status, 200);
        strictEqual((await otherLive!.text()).includes('other app private screen'), true);
        strictEqual((await fetch(new URL('/', previewUrl), { headers: { cookie, host: 'other.app.localhost' } })).status, 403, 'other app host refused');
        const expiry = Date.parse(expiresAt);
        strictEqual(Number.isFinite(expiry), true);
        const realNow = Date.now;
        try {
          Date.now = () => expiry - 1;
          strictEqual((await fetch(new URL('/', previewUrl), { headers: { cookie } })).status, 200, 'live at expiry minus one millisecond');
          Date.now = () => expiry;
          const expired = await fetch(new URL('/', previewUrl), { headers: { cookie } });
          strictEqual(expired.status, 410, 'closed at expiry');
          deepStrictEqual(await expired.json(), { error: 'preview-link-expired' });
          strictEqual((await fetch(previewUrl)).status, 410);
        } finally { Date.now = realNow; }
        rmSync(join(root, 'app-preview-snapshots', 'booking', sourceFingerprint));
        const unavailable = await routeRequest(new Request('http://localhost/v1/apps/booking/versions/old-v1/preview?environment=simulation', { method: 'POST', headers: { authorization: `Bearer ${credential}` } }), historyOpts, {} as never, null, createDevProxyRuntimeRef());
        strictEqual(unavailable?.status, 404);
        deepStrictEqual(await unavailable!.json(), { error: 'preview-unavailable' });
        ctx.recorder.event('hosted-snapshot-opened', { old: true, live: false, expiry: 'refused at deadline', boundaries: 'other app, chat, files' });
      } finally { liveHost?.appHost.close(); closeVersionPreviewManager(root); lifecycle.close(); }
    } finally { simulations.close(); }
    return { ok: true };
  },
}];
