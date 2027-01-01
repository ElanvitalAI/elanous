import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createPreviewData } from '../../../instant-apps/preview-data.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { AppTryChangeManager } from '../../../nexus/apps/app-try-change.js';
import type { SimWorldScenario } from '../types.js';
import { inspectChangePreview } from '../../../../apps/pwa/src/components/apps/change-preview.scene.js';
import { simWorldScenarios as previousScenarios } from './appw-build-change-by-sentence.js';

export const appwBuildChangeBySentenceRestC1Scene: SimWorldScenario = {
  id: 'APPW-BUILD-CHANGE-BY-SENTENCE-REST-C1',
  title: 'An existing page app receives a separate preview without changing its live version.',
  async run(ctx) {
    const store = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), instantAppsPolicy());
    store.save('booking', 'Booking', '<html><body>Live booking</body></html>');
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sentence: 'Change Booking to a blue header' }),
    }), {
      root: ctx.universeRoot,
      changePage: async () => '<html><body>Blue booking</body></html>',
      host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }),
    });
    const body = await response.json() as { result?: { app?: { id?: string; previewAddress?: string }; liveVersion?: string } };
    const previewResponse = await handleInstantApps(new Request('http://localhost/v1/instant-apps/booking?v=2'), store, {} as never);
    const preview = await previewResponse!.json() as { page?: string };
    const data = new Map([['elanous.instant-app.booking.reservations', '["Ada"]']]);
    const previewData = createPreviewData({ getItem: key => data.get(key) ?? null });
    const beforeData = previewData.kept('elanous.instant-app.booking.reservations');
    previewData.keep('elanous.instant-app.booking.reservations', ['Grace']);
    const old = new AppTryChangeManager().startPreview({ changeId: 'try-1', appId: 'booking', baseCheckpoint: { versionId: '1', fingerprint: 'base' }, previewVersionId: '2', previewFingerprint: 'preview', previewUrl: '/preview', summary: 'Add a calendar' });
    const checks = [
      { id: 'new-preview', ok: response.status === 201 && body.result?.app?.id === 'page:booking' && body.result.app.previewAddress === '/app/apps/run/?app=booking&version=2' && preview.page === '<html><body>Blue booking</body></html>', detail: 'The actual change and page routes serve version 2 for the same app.' },
      { id: 'live-preserved', ok: body.result?.liveVersion === '1' && store.read('booking')?.current === 1 && store.page('booking') === '<html><body>Live booking</body></html>', detail: 'The current version and its page remain unchanged.' },
      { id: 'data-preserved', ok: JSON.stringify(beforeData) === '["Ada"]' && JSON.stringify(previewData.kept('elanous.instant-app.booking.reservations')) === '["Grace"]' && data.get('elanous.instant-app.booking.reservations') === '["Ada"]', detail: 'Preview writes use an overlay and leave the live app data intact.' },
      { id: 'previous-flow', ok: old.changeId === 'try-1' && old.summary === 'Add a calendar' && old.status === 'previewing', detail: 'The existing try-change flow still returns its preview and plan.' },
    ];
    const viewFailures = await inspectChangePreview(body.result?.app?.previewAddress ?? '', async (path, init) => {
      const result = await handleInstantApps(new Request(new URL(path, 'http://localhost'), init), store, {} as never);
      if (!result) throw new Error(`unexpected route ${path}`);
      return result;
    });
    const currentAfterView = store.read('booking')?.current;
    if (currentAfterView !== 1) viewFailures.push(`live version after preview use: expected 1, observed ${JSON.stringify(currentAfterView)}`);
    const previous = await previousScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'previous-work') });
    const failed = checks.filter(check => !check.ok);
    const differences = [...failed.map(check => `${check.id}: ${check.detail}`), ...viewFailures, ...(!previous.ok ? [`existing-work regression: ${previous.diff ?? previous.reason}`] : [])];
    return differences.length === 0 ? { ok: true } : { ok: false, diff: differences.join('; ') };
  },
};

export const simWorldScenarios = [appwBuildChangeBySentenceRestC1Scene];
