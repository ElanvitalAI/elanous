import { strictEqual, deepStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { listAppCards } from '../../../app-card/list.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REBUILD-PR-63232-PROOF', title: 'Change previews have separate addresses on the app page',
  async run(ctx) {
    const store = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), instantAppsPolicy());
    strictEqual(store.save('booking', 'Booking', '<html>live</html>').ok, true);
    const sources = { root: ctx.universeRoot, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }),
      changePage: async ({ sentence }: { sentence: string; page: string }) => `<html>${sentence}</html>` };
    for (const sentence of ['Booking blue', 'Booking green']) {
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps/change', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sentence }) }), sources);
      strictEqual(response.status, 201);
    }
    const addresses = listAppCards(sources, 'http://localhost')[0]!.previewVersions!.map(v => v.address);
    deepStrictEqual(addresses.map(a => new URL(a).searchParams.get('version')), ['2', '3']);
    strictEqual(store.page('booking'), '<html>live</html>');
    const React = requirePwa('react');
    const { renderToStaticMarkup } = requirePwa('react-dom/server');
    const { AppVersionPreviews } = await import('../../../../apps/pwa/src/components/apps/AppVersionPreviews.js');
    const html: string = renderToStaticMarkup(React.createElement(AppVersionPreviews, { slug: 'booking', versions: store.read('booking')!.versions }));
    for (const [index, address] of addresses.entries()) {
      const url = new URL(address);
      strictEqual(html.includes(`app=booking&amp;version=${index + 2}`), true);
      const response = await handleInstantApps(new Request(`http://localhost/v1/instant-apps/booking?v=${url.searchParams.get('version')}`), store, {} as never);
      strictEqual(response?.status, 200);
      strictEqual((await response!.json() as { page: string }).page, `<html>Booking ${index ? 'green' : 'blue'}</html>`);
    }
    for (let n = 0; n < 31; n++) store.save('booking', 'Booking', `<html>later ${n}</html>`);
    const retired = await handleInstantApps(new Request('http://localhost/v1/instant-apps/booking?v=2'), store, {} as never);
    strictEqual(retired?.status, 404);
    deepStrictEqual(await retired!.json(), { error: 'version-unavailable' });
    ctx.recorder.event('preview-addresses', { addresses: addresses.length, live: 1, retired: 'unavailable' });
    return { ok: true };
  },
}];
