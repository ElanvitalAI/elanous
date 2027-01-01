// C2 of APPS-LOG-FIX-THIS: the repair that follows an app-error request ends as a new version in preview, and the live version stays.
import { join } from 'node:path';
import { handleMyApps } from '../../../app-card/routes.js';
import { herePage } from '../../../app-places/here.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-LOG-FIX-THIS-REST-C2',
  title: 'The repair that follows ends as a new version in preview and the live version stays',
  async run(ctx) {
    const root = join(ctx.universeRoot, `repair-c2-${ctx.seed}`);
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    const livePage = '<html><body><h1>Live booking</h1></body></html>';
    const repairedPage = '<html><body><h1>Repaired booking</h1></body></html>';
    if (!store.save('booking', 'Booking', livePage).ok) return simWorldFailure('Could not keep the live app for the scene');
    const calls: string[] = [];
    const place = herePage(store, 'booking');
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sentence: '고쳐 줘: Booking 머리글을 고쳐 줘' }),
    }), {
      root,
      pagePlace: slug => ({ ...place, preview: (input, sources) => { calls.push('preview'); return place.preview(input, sources); } }),
      changePage: async () => repairedPage,
      host: { slugs: [], getManifest: () => undefined },
      lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected checkpoint'); }, close: () => {} }),
    });
    if (response.status !== 201) return simWorldFailure(`Expected the repair to end as a preview, got HTTP ${response.status}`);
    const body = await response.json() as { result?: { app?: { id?: string; state?: string; previewAddress?: string }; liveVersion?: string } };
    if (calls.join(',') !== 'preview') return simWorldFailure(`The repair must go through preview only, got: ${calls.join(',')}`);
    const app = body.result?.app;
    if (!app || app.id !== 'page:booking' || app.state !== 'preview') return simWorldFailure(`Expected page:booking to end as a preview, got ${JSON.stringify(app)}`);
    if (app.previewAddress !== '/app/apps/run/?app=booking&version=2') return simWorldFailure(`Expected the repair to end as version 2 in preview, got ${String(app.previewAddress)}`);
    const after = store.read('booking');
    if (body.result?.liveVersion !== '1' || after?.current !== 1 || store.page('booking') !== livePage) return simWorldFailure('Expected the live version to stay');
    if (after?.versions[1]?.n !== 2 || store.page('booking', 2) !== repairedPage) return simWorldFailure('Expected the repair to register the new version');
    ctx.recorder.event('check', { id: 'C2', previewVersion: 2, liveVersion: 1 });
    return { ok: true };
  },
}];
