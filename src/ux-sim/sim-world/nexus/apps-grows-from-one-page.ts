// APPS-GROWS-FROM-ONE-PAGE: a one-page app grows into a database-backed app through the shipped Nexus door.
import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createObjectStore } from '../../../storage/object-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPS-GROWS-FROM-ONE-PAGE',
    title: 'A one-page app grows into a database-backed app and keeps its name, link, and versions',
    async run(ctx) {
      const root = join(ctx.universeRoot, `grow-${ctx.seed}-${crypto.randomUUID()}`);
      const previousConfig = getElanousConfigDirOverride();
      setElanousConfigDir(join(root, 'config'));
      const appsDir = join(root, 'apps');
      mkdirSync(appsDir, { recursive: true });
      const mounted = loadNexusAppHost(appsDir, undefined, {
        dir: join(root, 'auth'),
        databaseDirectory: join(root, 'db'),
        key: crypto.randomUUID() + crypto.randomUUID(),
      });
      const lifecycle = createAppLifecycleStore(join(root, 'app-lifecycle.sqlite'));
      const simulations = createAppSimulationStore(join(root, 'app-simulation.sqlite'));
      const thumbnails = createObjectStore({
        provider: 'local',
        localDir: join(root, 'objects'),
        bucket: '',
        publicBucket: '',
        prefix: '',
      });
      const openVersions = () => createAppVersionStore({
        databasePath: join(root, 'app-versions.sqlite'),
        lifecycle,
        simulations,
        thumbnails,
      });

      try {
        deepStrictEqual(mounted.issues, []);
        const instant = createInstantAppStore(
          join(root, 'instant-apps'),
          instantAppsPolicy(),
          () => new Date('2026-12-30T01:00:00.000Z'),
        );
        strictEqual(instant.save('booking', 'Booking Form', '<html><body>Booking v1</body></html>').ok, true);
        strictEqual(instant.save('booking', 'Booking Form', '<html><body>Booking v2</body></html>').ok, true);
        const beforePageJson = readFileSync(join(root, 'instant-apps', 'booking', 'app.json'), 'utf8');

        const credential = crypto.randomUUID();
        const opts = {
          metaApi: { bearerToken: credential, noAuth: false },
          appCatalogRoot: root,
          appHost: mounted.appHost,
          appLifecycleSnapshots: () => lifecycle.snapshots(),
          appVersionStore: openVersions,
          appPreviewUserSlug: 'owner',
        } as never;
        const ownerHeaders = { authorization: `Bearer ${credential}` };
        const ask = (path: string, method: string, body?: unknown) =>
          routeRequest(
            new Request(`http://127.0.0.1${path}`, {
              method,
              headers: body === undefined
                ? ownerHeaders
                : { ...ownerHeaders, 'content-type': 'application/json' },
              body: body === undefined ? undefined : JSON.stringify(body),
            }),
            opts,
            {} as never,
            null,
            createDevProxyRuntimeRef(),
          );

        const initialList = await ask('/v1/my-apps', 'GET');
        strictEqual(initialList?.status, 200, `expected initial list 200, observed ${initialList?.status}`);
        const { apps: beforeApps } = await initialList!.json() as { apps: Array<Record<string, unknown>> };
        const beforeCard = beforeApps.find(app => app.id === 'page:booking');
        strictEqual(beforeCard !== undefined, true, 'expected page:booking in initial list');
        strictEqual(beforeCard!.title, 'Booking Form');
        strictEqual(beforeCard!.address, 'http://127.0.0.1/app/apps/run/?app=booking');
        strictEqual(beforeCard!.versionCount, 2);
        ctx.recorder.event('one-page-ready', { id: beforeCard!.id, versionCount: beforeCard!.versionCount });

        // 1. Unconfirmed change requiring stored data must ask for confirmation with rule explanation
        const promptResp = await ask('/v1/my-apps/change', 'POST', {
          sentence: 'Store bookings in the app',
          appName: 'booking',
        });
        strictEqual(promptResp?.status, 409, `expected 409 confirmation prompt, observed ${promptResp?.status}`);
        const promptBody = await promptResp!.json() as { result: { status: string; explanation: string } };
        strictEqual(promptBody.result.status, 'needs-grow-confirmation');
        match(promptBody.result.explanation, /stored data/i);
        deepStrictEqual(mounted.appHost.slugs, []);
        ctx.recorder.event('grow-confirmation-required', { status: promptBody.result.status });

        // 2. Explicit refusal (confirmGrow: false) must refuse with what the one-page form cannot do
        const refuseResp = await ask('/v1/my-apps/change', 'POST', {
          sentence: 'Store bookings in the app',
          appName: 'booking',
          confirmGrow: false,
        });
        strictEqual(refuseResp?.status, 409, `expected 409 refusal, observed ${refuseResp?.status}`);
        const refuseBody = await refuseResp!.json() as { result: { status: string; reason: string } };
        strictEqual(refuseBody.result.status, 'grow-refused');
        match(refuseBody.result.reason, /single page/i);
        deepStrictEqual(mounted.appHost.slugs, []);
        ctx.recorder.event('grow-refused', { status: refuseBody.result.status });

        // 3. Explicit confirmation (confirmGrow: true) grows into database-backed hosted app
        const growResp = await ask('/v1/my-apps/change', 'POST', {
          sentence: 'Store bookings in the app',
          appName: 'booking',
          confirmGrow: true,
        });
        strictEqual(growResp?.status, 201, `expected 201 grown, observed ${growResp?.status}`);
        const growBody = await growResp!.json() as {
          result: {
            status: string;
            databaseBacked: boolean;
            firstScreenPreserved: boolean;
            app: { id: string; title: string; address: string; kind: string; versionCount: number };
          };
        };
        strictEqual(growBody.result.status, 'grown');
        strictEqual(growBody.result.databaseBacked, true);
        strictEqual(growBody.result.firstScreenPreserved, true);
        strictEqual(growBody.result.app.id, 'hosted:booking');
        strictEqual(growBody.result.app.title, 'Booking Form');
        strictEqual(growBody.result.app.address, 'http://127.0.0.1/app/apps/run/?app=booking');
        strictEqual(growBody.result.app.kind, 'service');
        strictEqual(growBody.result.app.versionCount, 3);
        ctx.recorder.event('app-grown', { id: growBody.result.app.id, kind: growBody.result.app.kind });

        // 4. Page store remained untouched
        strictEqual(readFileSync(join(root, 'instant-apps', 'booking', 'app.json'), 'utf8'), beforePageJson);

        // 5. Hosted app serves original page as first screen and persists data in its database
        const ownerSession = mounted.appHost.issueOwnerSession('booking', 'owner-1');
        const cookie = `__Host-app-session=${ownerSession.sessionToken}`;
        const screenResp = await mounted.appHost.handle(new Request('http://nexus.invalid/', {
          headers: { host: 'booking.app.localhost', cookie },
        }));
        strictEqual(screenResp?.status, 200, `expected first screen 200, observed ${screenResp?.status}`);
        match(await screenResp!.text(), /Booking v2/);

        const saveResp = await mounted.appHost.handle(new Request('http://nexus.invalid/__rpc/save', {
          method: 'POST',
          headers: {
            host: 'booking.app.localhost',
            origin: 'http://booking.app.localhost',
            cookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ params: { id: `res-${ctx.seed}`, data: 'Booking 10:00' } }),
        }));
        strictEqual(saveResp?.status, 200, `expected database save RPC 200, observed ${saveResp?.status}`);

        const listRpcResp = await mounted.appHost.handle(new Request('http://nexus.invalid/__rpc/list', {
          method: 'POST',
          headers: {
            host: 'booking.app.localhost',
            origin: 'http://booking.app.localhost',
            cookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ params: {} }),
        }));
        strictEqual(listRpcResp?.status, 200, `expected database list RPC 200, observed ${listRpcResp?.status}`);
        const rpcRows = await listRpcResp!.json() as { rows: Array<{ id: string; data: string }> };
        strictEqual(rpcRows.rows.some(row => row.id === `res-${ctx.seed}` && row.data === 'Booking 10:00'), true, 'expected the saved booking in the database, observed no matching row');
        ctx.recorder.event('database-backed-verified', { rowCount: rpcRows.rows.length });

        // 6. Earlier versions remain listed and labeled as one-page stage
        const versionsResp = await ask('/v1/my-apps/hosted%3Abooking/versions', 'GET');
        strictEqual(versionsResp?.status, 200, `expected versions 200, observed ${versionsResp?.status}`);
        const { versions } = await versionsResp!.json() as {
          versions: Array<{ versionId: string; stage?: string; stageLabel?: string }>;
        };
        const onePageVersions = versions.filter(version => version.stage === 'one-page');
        deepStrictEqual(onePageVersions.map(version => version.versionId).sort(), ['1', '2']);
        strictEqual(onePageVersions.every(version => version.stageLabel === 'one-page stage'), true);
        strictEqual(versions.some(version => version.versionId === 'v3' && version.stage === 'hosted'), true);
        ctx.recorder.event('versions-preserved', { count: versions.length, onePageCount: onePageVersions.length });

        return { ok: true };
      } catch (error) {
        return { ok: false, diff: error instanceof Error ? error.message : String(error) };
      } finally {
        mounted.appHost.close();
        simulations.close();
        lifecycle.close();
        if (previousConfig === undefined) resetElanousConfigDir();
        else setElanousConfigDir(previousConfig);
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
