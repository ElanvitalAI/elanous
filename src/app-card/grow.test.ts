import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstantAppStore } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { createAppLifecycleStore } from '../nexus/apps/app-db.js';
import { createAppSimulationStore } from '../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../nexus/apps/app-versions.js';
import { loadNexusAppHost } from '../nexus/apps/app-host.js';
import { createObjectStore } from '../storage/object-store.js';
import { handleMyApps } from './routes.js';
import type { AppCardSources } from './list.js';
import { detectOnePageGrowthNeed, growOnePageApp } from './grow.js';

const APP_AUTH_KEY = 'grow-test-signing-key-with-at-least-256-bits-for-hmac-sha256';

function setupWorld() {
  const root = mkdtempSync(join(tmpdir(), 'app-grow-test-'));
  const appsDir = join(root, 'apps');
  mkdirSync(appsDir, { recursive: true });
  const loaded = loadNexusAppHost(appsDir, undefined, {
    dir: join(root, 'auth'),
    databaseDirectory: join(root, 'databases'),
    key: APP_AUTH_KEY,
  });
  const lifecycle = createAppLifecycleStore(join(root, 'app-lifecycle.sqlite'));
  const simulations = createAppSimulationStore(join(root, 'app-simulation.sqlite'));
  const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
  const openVersions = () => createAppVersionStore({ databasePath: join(root, 'app-versions.sqlite'), lifecycle, simulations, thumbnails });
  const instant = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy(), () => new Date('2026-12-30T01:00:00.000Z'));

  const sources: AppCardSources = {
    root,
    appsDir,
    host: loaded.appHost,
    lifecycles: () => lifecycle.snapshots(),
    versions: openVersions,
    lifecycleStore: () => lifecycle,
    simulations: () => simulations,
    thumbnails,
  };

  return {
    root,
    appsDir,
    appHost: loaded.appHost,
    lifecycle,
    simulations,
    thumbnails,
    openVersions,
    instant,
    sources,
    close() {
      loaded.appHost.close();
      simulations.close();
      lifecycle.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe('app-card grow from one-page', () => {
  test('detects stored-data and background-job needs without catching ordinary UI edits', () => {
    expect(detectOnePageGrowthNeed('이제 예약을 저장해 줘')).toBe('stored-data');
    expect(detectOnePageGrowthNeed('저장 버튼을 파란색으로 바꿔 줘')).toBeNull();
    expect(detectOnePageGrowthNeed('저장버튼의 라벨을 바꿔 줘')).toBeNull();
    expect(detectOnePageGrowthNeed('저장 버튼으로 예약을 저장해 줘')).toBe('stored-data');
    expect(detectOnePageGrowthNeed('Store bookings in the app')).toBe('stored-data');
    expect(detectOnePageGrowthNeed('Run a background job every night')).toBe('background-job');
    expect(detectOnePageGrowthNeed('Change Booking to use a blue header')).toBeNull();
    expect(detectOnePageGrowthNeed('Change the booking schedule')).toBeNull();
    expect(detectOnePageGrowthNeed('')).toBeNull();
  });

  test('does not adopt an unrelated hosted app at the same address', async () => {
    const w = setupWorld();
    try {
      w.instant.save('booking', 'Booking Form', '<html><body>Original</body></html>');
      const list = await handleMyApps(new Request('http://localhost/v1/my-apps'), w.sources);
      const { apps } = await list.json() as { apps: import('./card.js').AppCard[] };
      const card = apps.find(app => app.id === 'page:booking')!;
      mkdirSync(join(w.appsDir, 'booking'), { recursive: true });
      writeFileSync(join(w.appsDir, 'booking', 'app.yaml'), 'unrelated service');
      await expect(growOnePageApp({ app: card, sentence: 'Store bookings', confirmGrow: true }, w.sources))
        .rejects.toThrow('A hosted app already uses this address');
      expect(readFileSync(join(w.appsDir, 'booking', 'app.yaml'), 'utf8')).toBe('unrelated service');
      expect(w.instant.page('booking')).toBe('<html><body>Original</body></html>');
      expect(w.lifecycle.events('booking')).toEqual([]);
    } finally { w.close(); }
  });

  test('requires confirmation, refuses on no, and grows on yes with database, same name/link, first screen, and one-page versions', async () => {
    const w = setupWorld();
    try {
      expect(w.instant.save('booking', 'Booking Form', '<html><body>Booking v1</body></html>').ok).toBe(true);
      expect(w.instant.save('booking', 'Booking Form', '<html><body>Booking v2</body></html>').ok).toBe(true);
      const beforePageJson = readFileSync(join(w.root, 'instant-apps', 'booking', 'app.json'), 'utf8');

      const beforeList = await handleMyApps(new Request('http://localhost/v1/my-apps'), w.sources);
      const beforeBody = await beforeList.json() as { apps: Array<{ id: string; title: string; address: string; versionCount: number }> };
      const beforeCard = beforeBody.apps.find(a => a.id === 'page:booking')!;
      expect(beforeCard.title).toBe('Booking Form');
      expect(beforeCard.address).toBe('http://localhost/app/apps/run/?app=booking');
      expect(beforeCard.versionCount).toBe(2);

      // 1. Without confirmation -> 409 needs-grow-confirmation
      const askResp = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sentence: '이제 예약을 저장해 줘', appName: 'booking' }),
      }), w.sources);
      expect(askResp.status).toBe(409);
      const askBody = await askResp.json() as { result: { status: string; explanation: string } };
      expect(askBody.result.status).toBe('needs-grow-confirmation');
      expect(askBody.result.explanation).toContain('stored data');
      expect(w.appHost.slugs).toEqual([]);

      // 2. Explicit refusal (confirmGrow: false) -> 409 grow-refused
      const refuseResp = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sentence: 'Store bookings', appName: 'booking', confirmGrow: false }),
      }), w.sources);
      expect(refuseResp.status).toBe(409);
      const refuseBody = await refuseResp.json() as { result: { status: string; reason: string } };
      expect(refuseBody.result.status).toBe('grow-refused');
      expect(refuseBody.result.reason).toContain('single page');
      expect(w.appHost.slugs).toEqual([]);

      // 3. Explicit confirmation (confirmGrow: true) -> 201 grown
      const growResp = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sentence: '이제 예약을 저장해 줘', appName: 'booking', confirmGrow: true }),
      }), w.sources);
      expect(growResp.status).toBe(201);
      const growBody = await growResp.json() as { result: { status: string; app: { id: string; title: string; address: string; kind: string; versionCount: number }; databaseBacked: boolean } };
      expect(growBody.result.status).toBe('grown');
      expect(growBody.result.databaseBacked).toBe(true);
      expect(growBody.result.app.id).toBe('hosted:booking');
      expect(growBody.result.app.title).toBe('Booking Form');
      expect(growBody.result.app.address).toBe(beforeCard.address);
      expect(growBody.result.app.kind).toBe('service');
      expect(growBody.result.app.versionCount).toBe(3);

      // Instant-apps store remained untouched
      expect(readFileSync(join(w.root, 'instant-apps', 'booking', 'app.json'), 'utf8')).toBe(beforePageJson);

      // Hosted app serves original page as first screen and supports database RPC
      const ownerSession = w.appHost.issueOwnerSession('booking', 'member-1');
      const cookie = `__Host-app-session=${ownerSession.sessionToken}`;
      const screen = (await w.appHost.handle(new Request('http://nexus.invalid/', {
        headers: { host: 'booking.app.localhost', cookie },
      })))!;
      expect(screen.status).toBe(200);
      expect(await screen.text()).toContain('Booking v2');

      const saveRpc = (await w.appHost.handle(new Request('http://nexus.invalid/__rpc/save', {
        method: 'POST',
        headers: { host: 'booking.app.localhost', origin: 'http://booking.app.localhost', cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ params: { id: 'res-1', data: 'Ada 10:00' } }),
      })))!;
      expect(saveRpc.status).toBe(200);

      const listRpc = (await w.appHost.handle(new Request('http://nexus.invalid/__rpc/list', {
        method: 'POST',
        headers: { host: 'booking.app.localhost', origin: 'http://booking.app.localhost', cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ params: {} }),
      })))!;
      expect(listRpc.status).toBe(200);
      const rows = await listRpc.json() as { rows: Array<{ id: string; data: string }> };
      expect(rows.rows.some(r => r.id === 'res-1' && r.data === 'Ada 10:00')).toBe(true);

      // Earlier versions are listed and labeled as one-page stage
      const versionsResp = await handleMyApps(new Request('http://localhost/v1/my-apps/hosted%3Abooking/versions'), w.sources);
      expect(versionsResp.status).toBe(200);
      const versionsBody = await versionsResp.json() as { versions: Array<{ versionId: string; stage?: string; stageLabel?: string }> };
      const onePageVersions = versionsBody.versions.filter(v => v.stage === 'one-page');
      expect(onePageVersions.map(v => v.versionId).sort()).toEqual(['1', '2']);
      expect(onePageVersions.every(v => v.stageLabel === 'one-page stage')).toBe(true);
    } finally {
      w.close();
    }
  });
});
