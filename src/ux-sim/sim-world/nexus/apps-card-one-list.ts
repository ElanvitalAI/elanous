// APPS-CARD-ONE-LIST: exercise the Nexus door with real, isolated stores.
import { deepStrictEqual, strictEqual, match } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createObjectStore } from '../../../storage/object-store.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { makeDesignLink } from '../../../nexus/api/design-link.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-ONE-LIST',
  title: 'App cards join the owner’s page and hosted app without hiding store disagreement',
  async run(ctx) {
    const root = join(ctx.universeRoot, `cards-${ctx.seed}-${crypto.randomUUID()}`);
    const previousConfig = getElanousConfigDirOverride();
    setElanousConfigDir(join(root, 'config'));
    mkdirSync(join(root, 'hosted', 'notes', 'out'), { recursive: true });
    writeFileSync(join(root, 'hosted', 'notes', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nversion: v1\nfrontend:\n  kind: static-export\n  out: out\n');
    writeFileSync(join(root, 'hosted', 'notes', 'out', 'index.html'), '<html>Notes</html>');
    const mounted = loadNexusAppHost(join(root, 'hosted'), undefined, { dir: join(root, 'auth'), databaseDirectory: join(root, 'db'), key: crypto.randomUUID() + crypto.randomUUID() });
    const ledger = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
    const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
    const openVersions = () => createAppVersionStore({ databasePath: join(root, 'versions.sqlite'), lifecycle: ledger, simulations, thumbnails });
    try {
      deepStrictEqual(mounted.issues, []);
      const pages = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy(), () => new Date('2026-01-02T00:00:00.000Z'));
      for (let i = 1; i <= 3; i++) strictEqual(pages.save('page', 'My page', `<html>${i}</html>`).ok, true);
      const event = (action: 'created' | 'promoted' | 'paused', id: string, extra: object = {}) => createAppLifecycleEvent({ appId: 'notes', action, actor: 'user', environment: 'live', ...extra }, { id: () => id, now: () => new Date(`2026-01-0${id === 'create' ? 1 : id === 'promote' ? 2 : 3}T00:00:00.000Z`) });
      ledger.appendEvent(event('created', 'create'));
      const fingerprint = 'a'.repeat(64);
      ledger.appendEvent(event('promoted', 'promote', { appVersion: 'v1', appFingerprint: fingerprint, receiptId: 'receipt-1', runId: 'run-1' }));
      simulations.record({ runId: 'run-1', events: [{ kind: 'app.sim.step', appId: 'notes', runId: 'run-1', ts: 1, data: { step: 'preview', message: 'ok', receiptId: 'receipt-1' } }], receipts: [{ id: 'receipt-1', appId: 'notes', runId: 'run-1', appFingerprint: fingerprint, outcome: 'passed', summary: 'ok' }] });
      const key = `apps/notes/versions/v1/${fingerprint}/receipt-1.png`;
      thumbnails.put(key, Buffer.from('image'), { contentType: 'image/png' });
      const writer = openVersions();
      try { writer.checkpoint('notes', { eventId: 'promote', trigger: 'deploy', summary: 'Initial', thumbnailObjectKey: key }); } finally { writer.close(); }
      ledger.appendEvent(event('paused', 'pause'));
      const credential = crypto.randomUUID();
      const opts = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root, appHost: mounted.appHost,
        appLifecycleSnapshots: () => ledger.snapshots(), appVersionStore: openVersions, appPreviewUserSlug: 'owner' } as never;
      const ask = (path: string, method: string, headers: Record<string, string> = {}) =>
        routeRequest(new Request(`http://127.0.0.1${path}`, { method, headers }), opts, {} as never, null, createDevProxyRuntimeRef());
      const unowned = await ask('/v1/my-apps', 'GET');
      strictEqual(unowned?.status, 401, `expected unowned list 401, observed ${unowned?.status}`);
      const link = makeDesignLink({ folder: '', app: 'page' });
      const opened = await routeRequest(new Request(`http://127.0.0.1/app-link/${link.key}`), opts,
        { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, createDevProxyRuntimeRef());
      strictEqual(opened?.status, 303, `expected link to open with 303, observed ${opened?.status}`);
      const cookie = opened!.headers.get('set-cookie')?.split(';')[0];
      strictEqual(typeof cookie, 'string', 'expected link cookie');
      const visitor = await ask('/v1/my-apps/page/publish', 'POST', { cookie: cookie! });
      strictEqual(visitor?.status, 401, `expected visitor action 401, observed ${visitor?.status}`);
      const owner = { authorization: `Bearer ${credential}` };
      const list = await ask('/v1/my-apps', 'GET', owner);
      strictEqual(list?.status, 200, `expected owner list 200, observed ${list?.status}`);
      const { apps } = await list!.json() as { apps: Array<Record<string, unknown>> };
      strictEqual(apps.length, 2, `expected 2 apps, observed ${apps.length}`);
      const page = apps.find(app => app.id === 'page:page')!;
      const hosted = apps.find(app => app.id === 'hosted:notes')!;
      deepStrictEqual([page.title, page.kind, page.state, page.liveVersion, page.address, page.versionCount], ['My page', 'page', 'live', '3', 'http://127.0.0.1/app/apps/run/?app=page', 3]);
      deepStrictEqual([hosted.title, hosted.kind, hosted.state, hosted.liveVersion, hosted.address, hosted.versionCount, hosted.changedAt], ['Notes', 'site', 'asleep', 'v1', 'https://notes--owner.elanous.app', 1, '2026-01-03T00:00:00.000Z']);
      deepStrictEqual([page.previewAddress, page.runtimeLocation, page.changedAt], [null, 'this computer', '2026-01-02T00:00:00.000Z']);
      deepStrictEqual([hosted.previewAddress, hosted.runtimeLocation], ['https://notes-sim--owner.elanous.app', 'this computer']);
      deepStrictEqual(hosted.availableActions, ['preview', 'publish', 'rollback', 'stop', 'start', 'put-away', 'restore', 'logs', 'build-log', 'values', 'jobs', 'numbers', 'protect', 'data', 'place', 'comments', 'domain']);
      const detail = await ask('/v1/my-apps/hosted%3Anotes', 'GET', owner);
      deepStrictEqual(await detail!.json(), { app: hosted });
      rmSync(join(root, 'instant-apps', 'page', 'v3.html'));
      const broken = await ask('/v1/my-apps', 'GET', owner);
      const brokenApps = (await broken!.json() as { apps: Array<Record<string, unknown>> }).apps;
      strictEqual(brokenApps.length, 2, `expected 2 apps after missing page, observed ${brokenApps.length}`);
      const failing = brokenApps.find(app => app.id === 'page:page')!;
      strictEqual(failing.state, 'failing');
      match(String(failing.reason), /current version is 3.*missing/);
      const missingCheckpoint = createAppLifecycleEvent({ appId: 'orphan', action: 'created', actor: 'user', environment: 'live', appVersion: 'v9' }, { id: () => 'orphan-create', now: () => new Date('2026-01-04T00:00:00.000Z') });
      ledger.appendEvent(missingCheckpoint);
      const disagreed = await ask('/v1/my-apps', 'GET', owner);
      const disagreedApps = (await disagreed!.json() as { apps: Array<Record<string, unknown>> }).apps;
      strictEqual(disagreedApps.length, 3, `expected 3 cards with an orphan ledger record, observed ${disagreedApps.length}`);
      const orphan = disagreedApps.find(app => app.id === 'hosted:orphan')!;
      strictEqual(orphan.state, 'failing');
      match(String(orphan.reason), /App host has no manifest; lifecycle ledger says draft/);
      match(String(orphan.reason), /Lifecycle ledger says live version v9; version store has no matching live checkpoint/);
      const acts = ['preview', 'publish', 'rollback', 'stop', 'start', 'put-away', 'restore', 'logs', 'build-log', 'values', 'jobs', 'numbers', 'protect', 'data', 'place', 'comments', 'domain'];
      for (const act of acts) {
        const result = await ask(`/v1/my-apps/page/${act}`, 'POST', owner);
        strictEqual(result?.status, 501, `expected ${act} 501, observed ${result?.status}`);
        deepStrictEqual(await result!.json(), { ok: false, reason: 'not-yet' });
      }
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
    finally { ledger.close(); simulations.close(); mounted.appHost.close(); if (previousConfig) setElanousConfigDir(previousConfig); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  },
}];
