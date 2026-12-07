// COMPUTE-GRANT-DESKTOP-REDEEM — one synthetic click → Accept → live badge flow.
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { initialGrantScreen, previewGrant, acceptGrant, seatCreditBadge, grantSeats } from '../../../../apps/desktop/src/credit-redeem/grant-screen.js';
import { GrantScreenOpener, GRANT_LINK_CHANNEL, type GrantScreenWindowLike } from '../../../../apps/desktop/src/credit-redeem/grant-screen-window.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COMPUTE-GRANT-DESKTOP-REDEEM',
  title: 'Desktop grant redeem: elanous://grant link → Accept screen → credit badge',
  async run(ctx) {
    const relayOrigin = 'http://relay.test';
    const futureDate = '2027-01-05T23:59:59.000Z';
    const store = new GrantStore(':memory:', () => new Date('2026-12-20T10:00:00.000Z'));
    const policy = parseGrantPolicy({
      relay: { redeem_per_peer_per_min: 50 },
      jobs: { 'gpu-probe': { provider: 'runpod', image: 'img', gpu_types: ['G'], max_seconds: 360, max_usd_per_hour: 1 } },
    });
    const relay = makeGrantRelay({
      store, policy: () => policy,
      adapters: { runpod: { id: 'runpod', async run() { return { ok: true as const, output: {}, seconds: 1, costMicros: 0 }; } } },
      keyFor: async () => 'synthetic-provider-key', peer: () => 'desktop-sim', record: () => {},
      now: () => Date.parse('2026-12-20T10:00:00.000Z'),
    });
    const grant = store.createGrant({ label: 'Alice credit', provider: 'runpod', secretRef: 'RUNPOD_API_KEY', budgetMicros: 2_000_000, perSeatMicros: 1_000_000, expiresAt: futureDate, allow: ['gpu-probe'], runsPerHour: 20, concurrent: 1 });
    const code = store.share(grant.id, 10, null).code;
    const landing = await (await relay.handle(new Request(`${relayOrigin}/g/${code}`))).text();
    const link = landing.match(/elanous:\/\/grant\/[^"'<\s]+/)?.[0];
    if (!link) return { ok: false, diff: 'landing page did not expose a grant link' };

    const observed: { loaded: (() => void) | null; sent: { channel: string; value: unknown } | null } = { loaded: null, sent: null };
    const win: GrantScreenWindowLike = {
      webContents: {
        id: 1, setWindowOpenHandler() {},
        on(event, listener) { if (event === 'did-finish-load') observed.loaded = listener as () => void; },
        send(channel, value) { observed.sent = { channel, value }; },
      },
      async loadFile() { observed.loaded?.(); },
      isDestroyed: () => false, isMinimized: () => false, restore() {}, focus() {}, on() {},
    };
    const opener = new GrantScreenOpener({ createWindow: () => win, htmlPath: '/synthetic/grant-screen.html', preloadPath: '/synthetic/grant-preload.cjs' });
    opener.open(link);
    await Promise.resolve();
    if (observed.sent?.channel !== GRANT_LINK_CHANNEL || JSON.stringify(observed.sent.value) !== JSON.stringify({ code, relay: relayOrigin })) {
      return { ok: false, diff: 'link click did not reach the redeem window with its relay' };
    }
    ctx.recorder.step('link-click');
    const fetchVia = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
    const offer = await previewGrant(initialGrantScreen(link), { fetch: fetchVia });
    if (offer.screen !== 'offer' || offer.offer.from !== 'Alice credit' || offer.offer.perSeat !== '$1.00') {
      return { ok: false, diff: `Accept screen mismatch: ${JSON.stringify(offer)}` };
    }
    ctx.recorder.step('accept-screen');
    const root = join(ctx.universeRoot, 'desktop');
    const accepted = await acceptGrant(offer, { install: 'desktop-synthetic-001', name: 'Desktop', seatsPath: join(root, 'compute-grant', 'seats.json'), fetch: fetchVia });
    if (accepted.screen !== 'accepted' || accepted.badge.from !== 'Alice credit' || accepted.badge.left !== '$1.00') {
      return { ok: false, diff: `accepted badge mismatch: ${JSON.stringify(accepted)}` };
    }
    const live = await seatCreditBadge(grantSeats(root)[0]!, fetchVia);
    if (live?.from !== 'Alice credit' || live.left !== '$1.00') return { ok: false, diff: `live credit badge mismatch: ${JSON.stringify(live)}` };
    ctx.recorder.step('credit-badge');
    ctx.recorder.event('grant.redeemed', { badge: 'Credit by Alice credit · $1.00 left' });
    return { ok: true };
  },
}];
