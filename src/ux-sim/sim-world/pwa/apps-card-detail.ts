// A card link opens the shipped page, with the daemon boundary supplying a synthetic app and its releases.
import { createRequire } from 'node:module';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppArchiveRoute } from '../../../nexus/apps/app-archive.js';
import { createAppSiteTakeDownRoute } from '../../../nexus/apps/app-site-deploy.js';
import { createAppPromoteRoute } from '../../../nexus/apps/app-promote.js';
import { fingerprintAppSourceDirectory, withAppSourceLock } from '../../../nexus/apps/app-source-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-DETAIL', title: 'Open an app detail from its card',
  async run(ctx) {
    const globals = globalThis as Record<string, unknown>;
    const oldWindow = globals.window, oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
    let tree: any;
    let lifecycle: ReturnType<typeof createAppLifecycleStore> | undefined;
    let simulations: ReturnType<typeof createAppSimulationStore> | undefined;
    try {
      for (const file of ['apps/pwa/src/app/apps/AppStudio.tsx', 'apps/pwa/src/components/my-apps/AppPage.tsx']) ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      globals.window = { location: { search: '' } };
      const { createElement } = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { AppStudio } = await import('../../../../apps/pwa/src/app/apps/AppStudio.js');
      const { default: Page } = await import('../../../../apps/pwa/src/app/apps/app/page.js');
      const root = join(ctx.universeRoot, `app-actions-${ctx.seed}`);
      const source = join(root, 'notes');
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'app.yaml'), 'slug: notes\n');
      const fingerprint = fingerprintAppSourceDirectory(source);
      lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
      simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
      simulations.record({ runId: 'run-one', events: [{ kind: 'app.sim.step', appId: 'notes', runId: 'run-one', ts: 1, data: { step: 'check', message: 'ok', receiptId: 'receipt-one' } }], receipts: [{ id: 'receipt-one', appId: 'notes', runId: 'run-one', outcome: 'passed', summary: 'ok', appFingerprint: fingerprint }] });
      const route = createAppPromoteRoute({ simulations, lifecycle, hasApp: id => id === 'notes', authorizeOwner: () => true, currentFingerprint: () => fingerprint, withSourceLock: (id, run) => withAppSourceLock(id, source, run), config: () => ({}) });
      const appHost = { handle: () => undefined, slugs: ['notes'], getManifest: (id: string) => id === 'notes' ? { slug: id, title: 'Notes' } : undefined, databaseBackupStatus: () => null };
      const response = await routeRequest(new Request('http://nexus.invalid/v1/apps', { headers: { authorization: 'Bearer test-owner' } }), {
        metaApi: { bearerToken: 'test-owner', noAuth: false }, appHost, appRuntimeLocation: () => 'studio-node',
        appPreviewUserSlug: 'owner', appLifecycleSnapshot: () => ({ status: 'live', currentVersion: 'v3' }),
      } as never, {} as never, null, createDevProxyRuntimeRef());
      const listed = await response?.json() as { apps: Array<{ runtimeLocation?: string; production?: { href?: string; status?: string } }> };
      if (listed?.apps[0]?.runtimeLocation !== 'studio-node') return simWorldFailure(`Expected server runtime location studio-node; observed ${JSON.stringify(listed)}`);
      if (listed.apps[0]?.production?.href !== 'https://notes--owner.elanous.app' || listed.apps[0]?.production?.status !== 'live') return simWorldFailure(`Expected live app address; observed ${JSON.stringify(listed.apps[0]?.production)}`);
      const apps = [{ slug: 'notes', name: 'Notes', runtimeLocation: listed.apps[0]!.runtimeLocation, simulation: { href: 'https://notes.example.test/preview', receipts: simulations.snapshot('notes').receipts }, production: { status: 'live', href: 'https://notes.example.test' }, lifecycle: { status: 'live', currentVersion: 'v3' } }, { slug: 'other', name: 'Other' }];
      // Deliberately not ordered, so this tests the screen's ordering rather than the fixture's.
      const versions = [
        { versionId: 'v1', occurredAt: '2026-01-01T00:00:00Z', trigger: 'deploy', environment: 'live' },
        { versionId: 'v5', occurredAt: '2026-01-05T00:00:00Z', trigger: 'edit', environment: 'simulation', fingerprint, receiptId: 'receipt-one' },
        { versionId: 'v3', occurredAt: '2026-01-03T00:00:00Z', trigger: 'deploy', environment: 'live' },
        { versionId: 'v2', occurredAt: '2026-01-02T00:00:00Z', trigger: 'edit', environment: 'simulation' },
        { versionId: 'v4', occurredAt: '2026-01-04T00:00:00Z', trigger: 'edit', environment: 'simulation', fingerprint: 'b'.repeat(64), receiptId: 'unmatched-receipt' },
      ];
      const calls: string[] = [];
      let failVersions = false;
      let failPromotion = false;
      let promoteRequests = 0;
      let stopRequests = 0;
      let archiveRequests = 0;
      let failArchive = true;
      const archive = createAppArchiveRoute({ lifecycle, hasApp: id => id === 'notes', authorizeOwner: () => true,
        withSourceLock: (id, run) => withAppSourceLock(id, source, run) });
      let failStop = true;
      let publicAvailable = true;
      const takeDown = createAppSiteTakeDownRoute({
        configuredPublicUserId: 'demo', resolveOwner: async () => ({ memberId: 'member-demo', userSlug: 'demo', plan: 'free', entitlements: {} }),
        createFromTemplate: async () => ({ appRoot: source }), build: async () => ({ appRoot: source, verifyText: 'unused' }),
        publish: async () => {}, verify: async () => ({ status: 200, body: 'unused' }),
        takeDown: async () => { if (failStop) throw new Error('unavailable'); publicAvailable = false; },
      });
      const value = { client: { fetchJson: async (path: string, init?: RequestInit) => {
        calls.push(path);
        if (path === '/v1/apps') return { apps };
        if (path === '/v1/apps/notes/archive') {
          archiveRequests++;
          if (failArchive) throw new Error('offline');
          const response = await archive(new Request(`http://local${path}`, init));
          if (!response?.ok) throw new Error('archive refused');
          return response.json();
        }
        if (path === '/v1/apps/notes/deploy') {
          stopRequests++;
          const response = await takeDown(new Request(`http://local${path}`, init));
          if (!response?.ok) throw new Error('take-down refused');
          return response.json();
        }
        if (path === '/v1/apps/notes/promote') {
          promoteRequests++;
          if (failPromotion) throw new Error('offline');
          const response = await route(new Request(`http://local${path}`, init));
          if (!response?.ok) throw new Error('promotion refused');
          return response.json();
        }
        if (path.startsWith('/v1/apps/notes/version-preview?')) return { image: 'iVBORw0KGgo=' };
        if (path === '/v1/apps/notes/versions/v3/preview?environment=live' && init?.method === 'POST') return { previewUrl: 'https://preview.example.test/v3' };
        if (path === '/v1/my-apps/hosted%3Anotes/numbers') return { days: [] };
        if (path === '/v1/apps/notes/numbers') return { requests: 0, errors: 0, errorRate: 0, medianResponseTimeMs: null, tailResponseTimeMs: null, bytesSent: null, today: { requests: 0, errors: 0, errorRate: 0, medianResponseTimeMs: null, tailResponseTimeMs: null, bytesSent: null }, sevenDay: { requests: 0, errors: 0, errorRate: 0, medianResponseTimeMs: null, tailResponseTimeMs: null, bytesSent: null }, hourly: {}, statusClasses: { '2xx': 0, '4xx': 0, '5xx': 0 }, slowestPaths: [] };
        if (path === '/v1/my-apps/hosted%3Anotes/logs') return { records: [], before: 0 };
        if (path === '/v1/apps/notes/versions') { if (failVersions) throw new Error('offline'); return { versions }; }
        throw new Error(`Unexpected path ${path}`);
      } }, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} } as any;
      const render = (component: any) => createElement(DaemonContext.Provider, { value }, createElement(component));
      await act(async () => { tree = create(render(AppStudio)); });
      const links = tree.root.findAll((node: any) => node.type === 'a' && node.props.href === '/apps/app?id=notes');
      if (links.length !== 1) return simWorldFailure(`Expected one Notes detail link; observed ${links.length}`);
      // The browser follows the actual link's query on the static-export page.
      globals.window = { location: { search: new URL(links[0].props.href, 'http://local').search }, confirm: () => true };
      await act(async () => { tree.update(render(Page)); });
      const text = JSON.stringify(tree.toJSON());
      if (!text.includes('studio-node')) return simWorldFailure(`Expected runtime location studio-node; observed ${text}`);
      if (!text.includes('Notes') || !text.includes('live') || text.includes('Other')) return simWorldFailure(`C1 expected Notes and live only; observed ${text}`);
      const liveVersionLabels = tree.root.findAll((node: any) => node.type === 'p' && node.children.join('') === 'Live version: v3');
      if (liveVersionLabels.length !== 1 || !text.includes('https://notes.example.test')) return simWorldFailure(`Expected visible live version and address; observed ${text}`);
      const tabs = tree.root.findAll((node: any) => node.type === 'nav')[0]?.findAllByType('button').map((node: any) => node.children.join(''));
      if (JSON.stringify(tabs) !== JSON.stringify(['Versions', 'Logs', 'Values', 'Scheduled Jobs', 'Metrics', 'Protection', 'Data', 'Location'])) return simWorldFailure(`C1 expected eight tabs; observed ${JSON.stringify(tabs)}`);
      const rows = tree.root.findAll((node: any) => node.type === 'li' && node.findAll((child: any) => child.props?.['data-version']).length > 0);
      const ids = rows.map((row: any) => row.findAll((child: any) => child.props?.['data-version'])[0].props['data-version']);
      if (JSON.stringify(ids) !== JSON.stringify(['v5', 'v4', 'v3', 'v2', 'v1'])) return simWorldFailure(`U1 expected v5,v4,v3,v2,v1; observed ${JSON.stringify(ids)}`);
      const versionPreviews = rows.flatMap((row: any) => row.findAll((node: any) => node.type === 'button' && node.children.join('') === 'Open preview'));
      if (versionPreviews.length !== 5) return simWorldFailure(`Expected five version preview buttons; observed ${versionPreviews.length}`);
      await act(async () => { versionPreviews[2].props.onClick(); });
      const previewImages = tree.root.findAll((node: any) => node.type === 'div' && node.props.role === 'dialog').flatMap((node: any) => node.findAll((child: any) => child.type === 'img' && child.props.src === 'data:image/png;base64,iVBORw0KGgo='));
      if (previewImages.length !== 1 || !calls.includes('/v1/apps/notes/version-preview?version=v3&environment=live')) return simWorldFailure(`Expected v3 saved image and scoped request; observed ${previewImages.length} images and ${calls.join(',')}`);
      let opened = '';
      globals.window = { location: { search: '?id=notes' }, open: () => ({ opener: null, location: { replace: (url: string) => { opened = url; } }, close: () => {} }) };
      const hosted = rows[2].findAll((node: any) => node.type === 'button' && node.children.join('') === 'Open hosted preview');
      if (hosted.length !== 1) return simWorldFailure('Expected hosted preview beside the saved image');
      await act(async () => { hosted[0].props.onClick(); });
      if (opened !== 'https://preview.example.test/v3' || !calls.includes('/v1/apps/notes/versions/v3/preview?environment=live')) return simWorldFailure('Hosted preview must open its version-scoped URL');
      const rowText = (row: any): string => row.findAll((node: any) => typeof node.type === 'string').flatMap((node: any) => node.children.filter((child: any) => typeof child === 'string')).join(' ');
      const liveRows = rows.filter((row: any) => rowText(row).includes('Live'));
      if (liveRows.length !== 1 || liveRows[0].findAll((child: any) => child.props?.['data-version'])[0].props['data-version'] !== 'v3') return simWorldFailure(`U1 expected only v3 marked Live; observed ${liveRows.map((row: any) => row.findAll((child: any) => child.props?.['data-version'])[0]?.props['data-version']).join(',')}`);
      if (!rowText(rows[4]).includes('Not live')) return simWorldFailure('Expected the earlier deployed version v1 to say Not live');
      if (rowText(rows[2]).includes('Not live')) return simWorldFailure('The live version v3 must not say Not live');
      if (!rowText(rows[0]).includes('Preview')) return simWorldFailure('The simulation version v5 must remain Preview');
      if (rows[2].findByType('time').props.dateTime !== '2026-01-03T00:00:00Z' || !rowText(rows[2]).includes('deploy')) return simWorldFailure('C1 expected live release timestamp and trigger');
      if (!calls.includes('/v1/apps/notes/versions')) return simWorldFailure(`C1 expected app-scoped version request; observed ${calls.join(',')}`);
      const preview = tree.root.findAll((node: any) => node.type === 'a' && node.props.href === 'https://notes.example.test/preview');
      if (preview.length !== 1 || preview[0].children.join('') !== 'Preview') return simWorldFailure('Expected real simulation preview link');
      const selections = tree.root.findAllByType('input').filter((node: any) => node.props.name === 'promotion-version');
      const button = () => tree.root.findAllByType('button').find((node: any) => node.children.join('') === 'Publish this version');
      if (selections.length !== 2 || !button().props.disabled) return simWorldFailure('Expected promotion disabled until a version is selected');
      await act(async () => { selections[1].props.onChange(); });
      if (!button().props.disabled) return simWorldFailure('An unchecked version must not enable promotion');
      await act(async () => { selections[0].props.onChange(); });
      if (button().props.disabled) return simWorldFailure('Expected selected checked version to enable promotion');
      let confirmations = 0;
      globals.window = { location: { search: '?id=notes' }, confirm: () => { confirmations++; return false; } };
      await act(async () => { button().props.onClick(); });
      if (confirmations !== 1 || promoteRequests !== 0 || lifecycle.snapshot('notes')) return simWorldFailure('Declined confirmation must not send a promotion');
      globals.window = { location: { search: '?id=notes' }, confirm: () => { confirmations++; return undefined; } };
      await act(async () => { button().props.onClick(); });
      if (Number(confirmations) !== 2 || Number(promoteRequests) !== 0 || lifecycle.snapshot('notes')) return simWorldFailure('Dismissed confirmation must not send a promotion');
      globals.window = { location: { search: '?id=notes' }, confirm: () => { confirmations++; return true; } };
      failPromotion = true;
      await act(async () => { button().props.onClick(); });
      if (!JSON.stringify(tree.toJSON()).includes('Could not publish this app.') || lifecycle.snapshot('notes')) return simWorldFailure('Failed promotion must not claim success or write lifecycle');
      failPromotion = false;
      await act(async () => { button().props.onClick(); button().props.onClick(); });
      if (Number(confirmations) !== 4 || Number(promoteRequests) !== 2 || lifecycle.snapshot('notes')?.status !== 'live') return simWorldFailure(`Expected one confirmation and one successful promotion after failed attempt; observed ${confirmations} confirmations, ${promoteRequests} requests and ${lifecycle.snapshot('notes')?.status}`);
      if (!JSON.stringify(tree.toJSON()).includes('This version is published.')) return simWorldFailure('Expected confirmed promotion message');
      const stopButton = () => tree.root.findAllByType('button').find((node: any) => node.children.join('') === 'Stop');
      await act(async () => { stopButton().props.onClick(); });
      if (!publicAvailable || !JSON.stringify(tree.toJSON()).includes('Could not stop this app.')) return simWorldFailure('Failed take-down must leave the public app available and show an error');
      failStop = false;
      await act(async () => { stopButton().props.onClick(); stopButton().props.onClick(); });
      if (stopRequests !== 2 || publicAvailable || !JSON.stringify(tree.toJSON()).includes('App address taken down.')) return simWorldFailure(`Expected one successful take-down after retry; observed ${stopRequests} requests and available=${publicAvailable}`);
      const archiveButton = () => tree.root.findAllByType('button').find((node: any) => node.children.join('') === 'Archive');
      await act(async () => { archiveButton().props.onClick(); });
      if (!JSON.stringify(tree.toJSON()).includes('Could not archive this app.') || lifecycle.snapshot('notes')?.status !== 'live') return simWorldFailure('Expected failed archive to preserve live state');
      failArchive = false;
      await act(async () => { archiveButton().props.onClick(); archiveButton().props.onClick(); });
      if (archiveRequests !== 2 || lifecycle.snapshot('notes')?.status !== 'trashed' || !JSON.stringify(tree.toJSON()).includes('App archived.')) return simWorldFailure(`Expected archive retry to persist once, observed ${archiveRequests} requests and ${lifecycle.snapshot('notes')?.status}`);
      const chooser = tree.root.findAllByType('select');
      if (chooser.length !== 1 || chooser[0].findAllByType('option').length !== 8) return simWorldFailure('C1 expected mobile chooser with eight options');
      await act(async () => { chooser[0].props.onChange({ target: { value: 'Logs' } }); });
      if (!JSON.stringify(tree.toJSON()).includes('This app has printed nothing yet.')) return simWorldFailure('C1 expected empty Logs after choosing it');
      await act(async () => { chooser[0].props.onChange({ target: { value: 'Metrics' } }); });
      if (!calls.includes('/v1/apps/notes/numbers') || !JSON.stringify(tree.toJSON()).includes('Daily requests')) return simWorldFailure('Metrics must load the selected app’s real numbers view');
      ctx.recorder.event('check', { id: 'C1-U1', versions: ids });
      await act(async () => { tree.unmount(); tree = undefined; globals.window = { location: { search: '?id=missing' } }; tree = create(render(Page)); });
      const missing = JSON.stringify(tree.toJSON());
      if (!missing.includes('This app was not found.') || missing.includes('Notes') || !missing.includes('/app/apps/')) return simWorldFailure(`E1 expected missing message and back link; observed ${missing}`);
      ctx.recorder.event('check', { id: 'E1' });
      failVersions = true;
      await act(async () => { tree.unmount(); tree = undefined; globals.window = { location: { search: '?id=notes' } }; tree = create(render(Page)); });
      const failed = JSON.stringify(tree.toJSON());
      if (!failed.includes('Could not load versions.') || failed.includes('No versions yet.')) return simWorldFailure(`Expected version read failure, not empty list; observed ${failed}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { if (tree) tree.unmount(); simulations?.close(); lifecycle?.close(); globals.window = oldWindow; globals.IS_REACT_ACT_ENVIRONMENT = oldAct; }
  },
}];
