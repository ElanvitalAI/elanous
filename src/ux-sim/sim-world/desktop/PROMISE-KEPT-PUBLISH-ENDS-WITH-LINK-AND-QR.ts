import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { createMemberMiniBoardApi } from '../../../../apps/pwa/src/lib/member-mini-board-api.js';
import { handleBoardRoute, type BoardCardEvent, type BoardEventStore } from '../../../nexus/api/board-api.js';
import { createAppSiteDeployRoute, createAppSiteTakeDownRoute } from '../../../nexus/apps/app-site-deploy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as oldScenarios } from './publish-ends-with-link-and-qr.js';

const DOM_KEYS = [
  'window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MessageEvent', 'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function waitFor<T>(
  act: (fn: () => unknown) => Promise<void>,
  probe: () => T | null | false | undefined,
  timeoutMs = 2_000,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = probe();
    if (found) return found;
    if (Date.now() > deadline) return null;
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
    });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PUBLISH-ENDS-WITH-LINK-AND-QR',
  title: 'Publishing ends with one card on the member board: link, QR, phone preview and take-down',
  async run(ctx) {
    // E1 (pinned): everything PUBLISH-ENDS-WITH-LINK-AND-QR checks today still holds.
    const pinned = await oldScenarios[0]!.run(ctx);
    if (!pinned.ok) return pinned;

    const appSlug = `made-page-${ctx.seed}`;
    const memberId = `member-${ctx.seed}`;
    const userSlug = `member${ctx.seed}`;
    const expectedOrigin = `https://${appSlug}--${userSlug}.elanous.app`;
    const expectedPublicUrl = `${expectedOrigin}/`;
    let nowMs = Date.parse('2026-12-26T03:00:00.000Z');
    let signedIn = true;
    const mountedApps = new Set<string>();
    const boardEvents: BoardCardEvent[] = [];

    const store: BoardEventStore = {
      async query({ memberId: target, type }) {
        return type === 'board.card' ? boardEvents.filter(event => event.memberId === target) : [];
      },
      async append(event) {
        boardEvents.push(event);
      },
    };

    const resolveOwner = async () => (signedIn ? { memberId, userSlug, plan: 'free', entitlements: {} } : null);
    const runtime = {
      resolveOwner,
      configuredPublicUserId: userSlug,
      async createFromTemplate({ appSlug: slug }: { appSlug: string }) {
        return { appRoot: `${ctx.universeRoot}/apps/${slug}`, appSlug: slug };
      },
      async build({ source }: { source: { appRoot: string } }) {
        return { appRoot: `${source.appRoot}/out`, verifyText: 'Made page' };
      },
      async publish({ appSlug: slug }: { appSlug: string }) {
        mountedApps.add(slug);
      },
      async verify({ verifyText }: { verifyText: string }) {
        return mountedApps.has(appSlug)
          ? { status: 200, body: `<html><body><span hidden data-elanous-deploy-verification="${verifyText}"></span><h1>Made page</h1></body></html>` }
          : { status: 404, body: '' };
      },
      async recordPublished({ appSlug: slug, owner, publicUrl, runId }: {
        appSlug: string; owner: { memberId: string }; publicUrl: string; runId: string;
      }) {
        await store.append({
          type: 'board.card',
          cardId: `app-${slug}`,
          memberId: owner.memberId,
          state: 'released',
          appSlug: slug,
          runId,
          title: 'Made page',
          summary: '앱 공개 배포 완료',
          result: { publicUrl, resultUrl: publicUrl },
          at: new Date(nowMs++).toISOString(),
        });
      },
      async takeDown({ appSlug: slug }: { appSlug: string }) {
        mountedApps.delete(slug);
      },
      async recordTakenDown({ appSlug: slug, owner, publicUrl }: {
        appSlug: string; owner: { memberId: string }; publicUrl: string;
      }) {
        await store.append({
          type: 'board.card',
          cardId: `app-${slug}`,
          memberId: owner.memberId,
          state: 'taken-down',
          appSlug: slug,
          title: 'Made page',
          summary: 'The published page was taken down',
          result: { publicUrl },
          at: new Date(nowMs++).toISOString(),
        });
      },
    };

    const deployRoute = createAppSiteDeployRoute(runtime);
    const takeDownRoute = createAppSiteTakeDownRoute(runtime);

    const apiFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url);
      if (url.pathname === '/v1/members') {
        return signedIn
          ? Response.json({ member: { id: memberId }, appSlot: { appSlug } })
          : Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      if (url.pathname === '/v1/members/owner') {
        return signedIn
          ? Response.json({ memberId, appSlug })
          : Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      if (url.pathname === '/v1/briefings') return Response.json({ briefings: [] });
      if (url.pathname === `/v1/apps/${appSlug}/versions`) return Response.json({ versions: [] });

      const boardResponse = await handleBoardRoute(request, url.pathname, {
        store,
        resolveOwner: async () => (signedIn ? { memberId, appSlug } : null),
        now: () => nowMs,
      });
      if (boardResponse) return boardResponse;

      if (request.method.toUpperCase() === 'DELETE') {
        const takeDownResponse = await takeDownRoute(request);
        if (takeDownResponse) return takeDownResponse;
      } else {
        const deployResponse = await deployRoute(request);
        if (deployResponse) return deployResponse;
      }
      return Response.json({ error: 'not_found' }, { status: 404 });
    };

    // U1: Signed-in member deploys the made page through the shipped deploy route.
    const deployResponse = await apiFetch(`http://nexus.invalid/v1/apps/${appSlug}/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'made-page-template' }),
    });
    const deployBody = await deployResponse.json() as { rawOutput?: { status?: string; publicUrl?: string } };
    if (deployResponse.status !== 200 || deployBody.rawOutput?.status !== 'success' || deployBody.rawOutput?.publicUrl !== expectedOrigin) {
      return simWorldFailure(`Expected deploy HTTP 200 with ${expectedOrigin}, observed HTTP ${deployResponse.status} ${JSON.stringify(deployBody)}`);
    }
    if (!mountedApps.has(appSlug)) {
      return simWorldFailure('Expected deployed page to be mounted at its public address after deploy');
    }

    const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    const React = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
    const { act } = requirePwa('react-test-renderer') as { act: (fn: () => unknown) => Promise<void> };
    const { createRoot } = requirePwa('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');
    const { MemberMiniBoardScreen } = await import('../../../../apps/pwa/src/components/member-board/MemberMiniBoardView.js');

    const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://app/board' });
    const saved = new Map(DOM_KEYS.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const key of DOM_KEYS.slice(0, 7)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key as keyof typeof dom.window] });
    }
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });

    let app: ReturnType<typeof createRoot> | undefined;
    const mountScreen = async () => {
      const api = createMemberMiniBoardApi(
        'http://nexus.invalid',
        apiFetch as typeof fetch,
        () => ({ addEventListener() {}, close() {} }) as unknown as EventSource,
      );
      app = createRoot(dom.window.document.getElementById('root')!);
      await act(async () => {
        app!.render(React.createElement(MemberMiniBoardScreen, { api }));
      });
    };
    const unmountScreen = async () => {
      if (!app) return;
      await act(async () => {
        app!.unmount();
      });
      app = undefined;
    };

    try {
      // E1 (not signed in): board asks to sign in and keeps the published page; unauthenticated take-down is refused.
      signedIn = false;
      const unauthTakeDown = await apiFetch(`http://nexus.invalid/v1/apps/${appSlug}/deploy`, { method: 'DELETE' });
      if (unauthTakeDown.status !== 401 || !mountedApps.has(appSlug)) {
        return simWorldFailure(`Expected unauthenticated take-down HTTP 401 and page kept, observed HTTP ${unauthTakeDown.status} mounted=${mountedApps.has(appSlug)}`);
      }
      await mountScreen();
      const signInPrompt = await waitFor(act, () => {
        const text = dom.window.document.body.textContent ?? '';
        return text.includes('로그인한 회원 본인만 보드를 확인할 수 있습니다.')
          && text.includes('회원 로그인 후 본인 보드를 확인해 주세요.')
          ? text : null;
      });
      if (!signInPrompt || dom.window.document.querySelector('[data-published-card]') || !mountedApps.has(appSlug)) {
        return simWorldFailure('Expected sign-in prompt without published card and with page kept when not signed in');
      }
      await unmountScreen();

      // C1: Signed-in member sees one card with live link, QR code, phone-width picture, and Take it down.
      signedIn = true;
      await mountScreen();
      const publishedCard = await waitFor(act, () => {
        const card = dom.window.document.querySelector('[data-published-card]');
        const qr = card?.querySelector('img[alt="QR code for the live page"]') as HTMLImageElement | null;
        return card && qr?.getAttribute('src')?.startsWith('data:image/png;base64,') ? { card, qr } : null;
      });
      if (!publishedCard) {
        return simWorldFailure(`Expected [data-published-card] with QR PNG image, observed: ${dom.window.document.body.innerHTML.slice(0, 400)}`);
      }

      const liveLink = publishedCard.card.querySelector('a') as HTMLAnchorElement | null;
      if (!liveLink || liveLink.getAttribute('href') !== expectedPublicUrl) {
        return simWorldFailure(`C1 expected live link ${expectedPublicUrl}, observed ${liveLink?.getAttribute('href') ?? 'missing'}`);
      }
      const phoneFrame = publishedCard.card.querySelector('iframe[title="Phone preview of the published page"]') as HTMLIFrameElement | null;
      const phoneContainer = phoneFrame?.parentElement as HTMLElement | null;
      if (!phoneFrame || phoneFrame.getAttribute('src') !== expectedPublicUrl || phoneContainer?.style.width !== '180px') {
        return simWorldFailure(`C1 expected 180px phone-width iframe for ${expectedPublicUrl}, observed src=${phoneFrame?.getAttribute('src') ?? 'missing'} width=${phoneContainer?.style.width ?? 'missing'}`);
      }

      const cardArticle = publishedCard.card.closest('article');
      const takeDownButton = Array.from(cardArticle?.querySelectorAll('button') ?? [])
        .find(button => button.textContent?.includes('Take it down')) as HTMLButtonElement | undefined;
      if (!takeDownButton) {
        return simWorldFailure('Expected Take it down button on the same published card');
      }
      ctx.recorder.event('promise-kept.publish-card', {
        publicUrl: expectedPublicUrl,
        qrPrefix: publishedCard.qr.getAttribute('src')?.slice(0, 22),
        phoneWidth: phoneContainer.style.width,
        hasTakeDown: true,
      });

      // C2 + U1: Clicking Take it down closes the address through DELETE /v1/apps/:slug/deploy and the card says so.
      await act(async () => {
        takeDownButton.click();
      });
      const statusEl = await waitFor(act, () => {
        const status = cardArticle?.querySelector('[role="status"]');
        return status?.textContent?.includes('Taken down — this address is no longer available.') ? status : null;
      });
      if (!statusEl) {
        return simWorldFailure(`C2 expected card status "Taken down — this address is no longer available.", observed: ${cardArticle?.textContent ?? 'missing'}`);
      }
      if (dom.window.document.querySelector('[data-published-card]')) {
        return simWorldFailure('C2 expected [data-published-card] to disappear after take-down');
      }
      if (mountedApps.has(appSlug)) {
        return simWorldFailure('C2 expected public address to be closed after take-down');
      }

      // Refresh from GET /v1/board confirms the server persisted the taken-down state.
      const refreshButton = Array.from(dom.window.document.querySelectorAll('button'))
        .find(button => button.textContent?.includes('새로고침')) as HTMLButtonElement | undefined;
      if (!refreshButton) return simWorldFailure('Missing refresh button on MemberMiniBoardScreen');
      await act(async () => {
        refreshButton.click();
      });
      const persisted = await waitFor(act, () => {
        const text = dom.window.document.body.textContent ?? '';
        return text.includes('The published page was taken down') && !dom.window.document.querySelector('[data-published-card]')
          ? text : null;
      });
      if (!persisted) {
        return simWorldFailure('C2 expected board refresh to show persisted taken-down summary without published card');
      }
      ctx.recorder.event('promise-kept.take-down', {
        closedAddress: !mountedApps.has(appSlug),
        statusText: statusEl.textContent,
      });
      return { ok: true };
    } finally {
      await unmountScreen();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
