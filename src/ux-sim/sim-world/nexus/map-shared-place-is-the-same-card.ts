// MAP-SHARED-PLACE-IS-THE-SAME-CARD — a place shared from a map app uses the answer's one ChatMap card.
// The map link is the chosen point; this scene never asks a real map server.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createSession, loadSession } from '../../../session/index.js';
import { readShared, cleanShared } from '../../../share/shared-thing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/${file}`, import.meta.url)));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAP-SHARED-PLACE-IS-THE-SAME-CARD',
  title: 'A place shared from a map app is the same one-pin card as an answer place',
  async run(ctx) {
    const sessionRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    try {
      const chat = createSession({ title: 'A place', origin: 'pwa' });
      const link = 'https://maps.apple.com/?q=Blue+Cafe&address=12+Main+Street&lat=37.5&lng=127.0';
      const request = new Request('http://127.0.0.1/v1/share', {
        method: 'POST',
        headers: { authorization: 'Bearer owner' },
        body: JSON.stringify({ key: `scene-map-shared-${ctx.engine}-${ctx.seed}`, to: { kind: 'chat', id: chat.id }, things: [{ kind: 'page', title: 'Maps', url: link }] }),
      });
      const response = await routeRequest(request, { metaApi: { noAuth: false, bearerToken: 'owner' } } as NexusHttpServerOpts, {} as never, null, createDevProxyRuntimeRef());
      assert.equal(response?.status, 200, 'expected /v1/share to accept the map link');
      const modelText = String(loadSession(chat.id)!.messages[0]!.content);
      const shared = readShared(modelText);
      assert.equal(shared?.things.length, 1, 'expected one shared thing');
      const thing = shared!.things[0]!;
      assert.equal(thing.kind, 'place', 'expected the map link to be read as a place');
      assert.deepEqual(thing.point, { lat: 37.5, lng: 127 }, 'expected the chosen point to survive unchanged');
      assert.ok(modelText.includes('> point: 37.5,127'), 'expected the AI card to receive the point as quoted data');

      const { createElement } = pwa('react');
      const { renderToStaticMarkup } = pwa('react-dom/server');
      const { DaemonContext } = page('components/providers/DaemonProvider.tsx');
      const { SharedCards } = page('components/share/SharedCards.tsx');
      const markup = renderToStaticMarkup(createElement(DaemonContext.Provider, { value: { config: { baseUrl: '' }, client: {} } }, createElement(SharedCards, { things: [thing], mine: false })));
      assert.equal((markup.match(/data-el="shared\.card"/g) ?? []).length, 1, 'expected one shared card');
      assert.equal((markup.match(/data-elanous-map-pin="1"/g) ?? []).length, 1, 'expected one pin in the shared place card');
      assert.ok(markup.includes('Blue Cafe') && markup.includes('12 Main Street'), 'expected the same place name and address in the card');

      const noPoint = cleanShared({ kind: 'place', title: 'Blue Cafe', placeAddress: '12 Main Street', url: 'https://maps.apple.com/?q=Blue+Cafe&address=12+Main+Street' });
      assert.ok(noPoint && !noPoint.point, 'expected a link without a point to stay a place without a guessed point');
      const withoutMap = renderToStaticMarkup(createElement(DaemonContext.Provider, { value: { config: { baseUrl: '' }, client: {} } }, createElement(SharedCards, { things: [noPoint!], mine: false })));
      assert.equal((withoutMap.match(/data-el="shared\.card"/g) ?? []).length, 1, 'expected the no-point place to remain one card');
      assert.equal((withoutMap.match(/data-elanous-map-pin=/g) ?? []).length, 0, 'expected no point and no map pin');
      ctx.recorder.event('chat.shared-place-card', { placeCount: 1, pinCount: 1, noPointFallback: true });
      return { ok: true } as const;
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'shared place card with one chosen point');
    } finally {
      if (sessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = sessionRoot;
    }
  },
}];
