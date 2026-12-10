// REVIEW-FIX-43874-2 — Links received during window loading deliver the latest link after renderer readiness.
// Regression for the GrantScreenOpener window→renderer delivery path landed by #43874
// (COMPUTE-GRANT-DESKTOP-REDEEM): while the redeem page is loading, its renderer has no
// `elanous:grant:link` listener yet — a link sent in that window is dropped, and the pre-fix code
// replayed only the *initial* link on did-finish-load. Contract under test: the NEWEST link is
// retained and delivered once the renderer is ready; a newer link always replaces an undelivered
// older one; after readiness a focused open delivers immediately; a reload re-arms retention.
import { GrantScreenOpener, GRANT_LINK_CHANNEL, type GrantScreenWindowLike } from '../../../../apps/desktop/src/credit-redeem/grant-screen-window.js';
import type { SimWorldScenario } from '../types.js';

const LINK_A = 'elanous://grant/AAAA-1111?relay=https%3A%2F%2Frelay-a.test';
const LINK_B = 'elanous://grant/BBBB-2222?relay=https%3A%2F%2Frelay-b.test';
const LINK_C = 'elanous://grant/CCCC-3333?relay=https%3A%2F%2Frelay-c.test';
const LINK_D = 'elanous://grant/DDDD-4444?relay=https%3A%2F%2Frelay-d.test';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-FIX-43874-2',
    title: 'Links received during window loading deliver the latest link after renderer readiness',
    async run(ctx) {
      // The renderer's bridge registers its link listener only when the page's script runs;
      // until then a webContents.send lands on no listener and is gone (Electron drops it).
      const renderer = { listenerReady: false, received: [] as Array<{ code: string; relay: string | null }> };
      // Holder object (not bare let): assignments made inside the `on()` callback must survive
      // control-flow narrowing at the call sites below, so the declared union type stays in force.
      const hooks: { didFinishLoad: (() => void) | null; didStartLoading: (() => void) | null } = {
        didFinishLoad: null,
        didStartLoading: null,
      };
      const win: GrantScreenWindowLike = {
        webContents: {
          id: 7,
          setWindowOpenHandler() { return { action: 'deny' }; },
          on(event, listener) {
            if (event === 'did-finish-load') hooks.didFinishLoad = listener as () => void;
            if (event === 'did-start-loading') hooks.didStartLoading = listener as () => void;
          },
          send(channel, value) {
            if (!renderer.listenerReady) return; // no listener yet — the message is dropped
            if (channel !== GRANT_LINK_CHANNEL) return;
            renderer.received.push(value as { code: string; relay: string | null });
          },
        },
        async loadFile() { /* the page keeps loading until we fire did-finish-load below */ },
        isDestroyed: () => false, isMinimized: () => false, restore() {}, focus() {}, on() {},
      };
      const opener = new GrantScreenOpener({ createWindow: () => win, htmlPath: '/synthetic/grant-screen.html', preloadPath: '/synthetic/grant-preload.cjs' });

      // 1) first open with a link while the page is still loading
      opener.open(LINK_A);
      // 2) successive links arrive during loading — each newer one supersedes the older
      opener.open(LINK_B);
      opener.open(LINK_C);
      if (renderer.received.length > 0) {
        return { ok: false, diff: `link delivered before the renderer listener was ready: ${JSON.stringify(renderer.received)}` };
      }
      // 3) the page finished loading and its script registered the listener, then did-finish-load fires
      renderer.listenerReady = true;
      hooks.didFinishLoad?.();
      // 4) only the latest link (C) may be delivered — no drop, no replay of the initial (A) or superseded (B)
      const got = JSON.stringify(renderer.received);
      // parseGrantDeepLink normalizes share codes with the ELN- prefix (normalizeShareCode).
      const want = JSON.stringify([{ code: 'ELN-CCCC-3333', relay: 'https://relay-c.test' }]);
      if (got !== want) {
        return { ok: false, diff: `after readiness delivered ${got}, want ${want} (latest only — no initial-link replay)` };
      }
      // 5) once ready, a focused open delivers immediately (no spurious retention)
      opener.open(LINK_D);
      const got2 = JSON.stringify(renderer.received);
      const want2 = JSON.stringify([
        { code: 'ELN-CCCC-3333', relay: 'https://relay-c.test' },
        { code: 'ELN-DDDD-4444', relay: 'https://relay-d.test' },
      ]);
      if (got2 !== want2) {
        return { ok: false, diff: `focused open after readiness delivered ${got2}, want ${want2}` };
      }
      // 6) a reload tears the listener down — a link arriving during the reload is retained again
      hooks.didStartLoading?.();
      renderer.listenerReady = false;
      opener.open(LINK_B);
      if (renderer.received.length !== 2) {
        return { ok: false, diff: `link delivered during a reload: ${JSON.stringify(renderer.received)}` };
      }
      renderer.listenerReady = true;
      hooks.didFinishLoad?.();
      const got3 = JSON.stringify(renderer.received);
      const want3 = JSON.stringify([
        { code: 'ELN-CCCC-3333', relay: 'https://relay-c.test' },
        { code: 'ELN-DDDD-4444', relay: 'https://relay-d.test' },
        { code: 'ELN-BBBB-2222', relay: 'https://relay-b.test' },
      ]);
      if (got3 !== want3) {
        return { ok: false, diff: `after reload delivered ${got3}, want ${want3}` };
      }
      ctx.recorder.step('latest-link-delivered');
      ctx.recorder.event('renderer.link-delivery', { latest: 'CCCC-3333', superseded: 'AAAA-1111,BBBB-2222', afterReadiness: 'DDDD-4444', duringReload: 'BBBB-2222' });
      return { ok: true };
    },
  },
];
