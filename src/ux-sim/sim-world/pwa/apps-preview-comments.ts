// APPS-PREVIEW-COMMENTS — A comment pinned on a preview is listed with its version and place, and one press prepares the change request
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { makeDesignLink } from '../../../nexus/api/design-link.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const PRODUCT_FILES = [
  'apps/pwa/src/components/my-apps/preview/CommentLayer.tsx',
  'apps/pwa/src/components/apps/InstantAppView.tsx',
  'apps/pwa/src/components/my-apps/AppPage.tsx',
  'src/app-card/acts/comments.ts',
  'src/nexus/api/app-link.ts',
  'src/instant-apps/routes.ts',
  'apps/pwa/src/lib/words/my-apps-comments.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPS-PREVIEW-COMMENTS',
    title: 'A comment pinned on a preview is listed with its version and place, and one press prepares the change request',
    async run(ctx) {
      const root = join(ctx.universeRoot, `preview-comments-${ctx.seed}-${crypto.randomUUID()}`);
      const previousConfig = getElanousConfigDirOverride();
      setElanousConfigDir(join(root, 'config'));
      const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://pwa.test/apps/' });
      const window = dom.window;
      const globals = {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        Element: window.Element,
        Node: window.Node,
        Event: window.Event,
        CustomEvent: window.CustomEvent,
        IS_REACT_ACT_ENVIRONMENT: true,
      };
      const previousGlobals = Object.fromEntries(
        Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
      );
      for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      }
      const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      let mountedRoot: { unmount(): void } | undefined;

      try {
        for (const file of PRODUCT_FILES) {
          ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
        }
        mkdirSync(root, { recursive: true });
        const pages = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
        for (let v = 1; v <= 4; v++) {
          const saved = pages.save(
            'booking',
            'Booking',
            `<html><head><title>Booking v${v}</title></head><body><button>Book v${v}</button></body></html>`,
          );
          assert.equal(saved.ok, true, `expected v${v} save ok`);
        }

        const ownerToken = crypto.randomUUID();
        const appHost = {
          handle: () => undefined,
          slugs: ['booking'],
          getManifest: (id: string) => (id === 'booking' ? { slug: 'booking', title: 'Booking', version: String(pages.read('booking')?.current ?? 4) } : undefined),
          databaseBackupStatus: () => null,
        };
        const opts = {
          metaApi: { bearerToken: ownerToken, noAuth: false },
          appCatalogRoot: root,
          appHost,
          appLifecycleSnapshots: () => [
            {
              appId: 'booking',
              status: 'draft' as const,
              currentVersion: String(pages.read('booking')?.current ?? 4),
              latestEvent: { occurredAt: '2026-12-30T00:00:00.000Z' },
            },
          ],
        } as never;

        const callServer = (path: string, init: RequestInit = {}, trusted = true) =>
          routeRequest(
            new Request(`http://127.0.0.1${path}`, init),
            opts,
            { requestIP: () => ({ address: trusted ? '127.0.0.1' : '203.0.113.9' }) } as never,
            null,
            createDevProxyRuntimeRef(),
          );

        // 1. Permission checks on preview links
        const editLink = makeDesignLink({ folder: '', app: 'booking' });
        const lookLink = makeDesignLink({ folder: '', app: 'booking', look: true });
        const otherLink = makeDesignLink({ folder: '', app: 'other' });

        const openEdit = await callServer(`/app-link/${editLink.key}`);
        assert.equal(openEdit?.status, 303, `expected edit link 303, observed ${openEdit?.status}`);
        const editCookie = openEdit!.headers.get('set-cookie')!.split(';')[0]!;

        const openLook = await callServer(`/app-link/${lookLink.key}`);
        assert.equal(openLook?.status, 303, `expected look link 303, observed ${openLook?.status}`);
        const lookCookie = openLook!.headers.get('set-cookie')!.split(';')[0]!;

        const openOther = await callServer(`/app-link/${otherLink.key}`);
        assert.equal(openOther?.status, 303, `expected other link 303, observed ${openOther?.status}`);
        const otherCookie = openOther!.headers.get('set-cookie')!.split(';')[0]!;

        const lookPost = await callServer('/v1/instant-apps/booking/comments', {
          method: 'POST',
          headers: { cookie: lookCookie, 'content-type': 'application/json' },
          body: JSON.stringify({ version: '4', x: 0.5, y: 0.5, elementName: 'Book button', text: 'nope' }),
        });
        assert.equal(lookPost?.status, 403, `expected look-only link POST 403, observed ${lookPost?.status}`);

        const wrongAppPost = await callServer('/v1/instant-apps/booking/comments', {
          method: 'POST',
          headers: { cookie: otherCookie, 'content-type': 'application/json' },
          body: JSON.stringify({ version: '4', x: 0.5, y: 0.5, elementName: 'Book button', text: 'nope' }),
        });
        assert.equal(wrongAppPost?.status, 403, `expected other-app link POST 403, observed ${wrongAppPost?.status}`);

        const imageAttempt = await callServer('/v1/instant-apps/booking/comments', {
          method: 'POST',
          headers: { cookie: editCookie, 'content-type': 'application/json' },
          body: JSON.stringify({
            version: '4',
            x: 0.5,
            y: 0.5,
            elementName: 'Book button',
            text: 'image test',
            image: 'data:image/png;base64,AA==',
          }),
        });
        assert.equal(imageAttempt?.status, 400, `expected unsolicited page image 400, observed ${imageAttempt?.status}`);

        const unauthBoard = await callServer('/v1/apps/booking/comments', { method: 'GET' });
        assert.equal(unauthBoard?.status, 401, `expected unauthenticated board comments 401, observed ${unauthBoard?.status}`);

        // 2. U1: Invited person opens preview frame (InstantAppView + CommentLayer) and pins "버튼이 너무 작아요" on v4
        const { createElement, act } = requirePwa('react');
        const { createRoot } = requirePwa('react-dom/client');
        const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
        const { InstantAppView } = await import('../../../../apps/pwa/src/components/apps/InstantAppView.js');
        const { AppPage } = await import('../../../../apps/pwa/src/components/my-apps/AppPage.js');

        const invitedClient = {
          async fetchResponse(path: string, init: RequestInit = {}) {
            const res = await callServer(path, {
              ...init,
              headers: { ...(init.headers as Record<string, string> | undefined), cookie: editCookie },
            });
            return res ?? new Response('not-found', { status: 404 });
          },
          async fetchJson(path: string, init: RequestInit = {}) {
            const res = await this.fetchResponse(path, init);
            if (!res.ok) throw new Error(String(res.status));
            return res.json();
          },
        };

        const host = window.document.getElementById('root')!;
        const reactRoot = createRoot(host);
        mountedRoot = reactRoot;

        await act(async () => {
          reactRoot.render(createElement(InstantAppView, { client: invitedClient, slug: 'booking', linked: true }));
        });
        for (let i = 0; i < 20 && !host.querySelector('[data-elanous-instant-app-comments]'); i++) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        }

        const iframe = host.querySelector('iframe');
        assert.ok(iframe, 'expected preview iframe');
        const iframeDoc = iframe.getAttribute('srcdoc') ?? '';
        assert.equal(iframeDoc.includes('CommentLayer') || iframeDoc.includes('data-elanous-comment'), false, 'expected app page unmodified');

        const commentBtn = host.querySelector('[data-elanous-instant-app-comments]') as HTMLButtonElement | null;
        assert.ok(commentBtn, 'expected Comments button in preview frame');
        await act(async () => { commentBtn.click(); });

        const surface = host.querySelector('[data-elanous-comment-surface]') as HTMLElement | null;
        assert.ok(surface, 'expected comment overlay surface');
        await act(async () => { surface.click(); });

        const inputs = [...host.querySelectorAll('input[type="text"]')] as HTMLInputElement[];
        assert.equal(inputs.length, 2, `expected 2 comment inputs, observed ${inputs.length}`);
        const [elementInput, textInput] = inputs;
        const setInput = (input: HTMLInputElement, value: string) => {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          setter?.call(input, value);
          input.dispatchEvent(new window.Event('input', { bubbles: true }));
        };
        await act(async () => {
          setInput(elementInput!, 'Book button');
          setInput(textInput!, '버튼이 너무 작아요');
        });
        const saveBtn = [...host.querySelectorAll('button')].find(btn => btn.textContent === 'Save comment');
        assert.ok(saveBtn, 'expected Save comment button');
        await act(async () => { saveBtn.click(); });
        for (let i = 0; i < 20 && !host.textContent?.includes('Comment saved.'); i++) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        }
        assert.ok(host.textContent?.includes('Comment saved.'), `expected Comment saved. notice; observed ${host.textContent}`);

        const storedRaw = JSON.parse(readFileSync(join(root, 'app-preview-comments', 'booking.json'), 'utf8')) as {
          comments: Array<Record<string, unknown>>;
        };
        assert.equal(storedRaw.comments.length, 1, 'expected 1 persisted comment');
        assert.equal(storedRaw.comments[0]!.version, '4');
        assert.equal(storedRaw.comments[0]!.elementName, 'Book button');
        assert.equal(storedRaw.comments[0]!.text, '버튼이 너무 작아요');
        assert.equal(storedRaw.comments[0]!.author, 'invited');
        assert.equal('image' in storedRaw.comments[0]!, false, 'expected no stored image');

        // 3. C1 + U1: Owner opens the board tab and prepares a change request with one press
        const ownerCalls: string[] = [];
        const ownerClient = {
          async fetchJson(path: string, init: RequestInit = {}) {
            ownerCalls.push(path);
            if (path === '/v1/apps') {
              return {
                apps: [{
                  slug: 'booking',
                  name: 'Booking',
                  lifecycle: { status: 'draft', currentVersion: String(pages.read('booking')?.current ?? 4) },
                }],
              };
            }
            if (path === '/v1/apps/booking/versions') {
              return {
                versions: (pages.read('booking')?.versions ?? []).map(v => ({
                  versionId: String(v.n),
                  occurredAt: v.at,
                  trigger: 'edit',
                  environment: 'simulation',
                })),
              };
            }
            const res = await callServer(path, {
              ...init,
              headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${ownerToken}` },
            });
            if (!res?.ok) throw new Error(String(res?.status ?? 500));
            return res.json();
          },
        };
        const ownerDaemon = { client: ownerClient, config: { baseUrl: '', token: ownerToken, provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} } as never;

        window.history.replaceState({}, '', '/apps/app/?id=booking');
        await act(async () => {
          reactRoot.render(createElement(DaemonContext.Provider, { value: ownerDaemon }, createElement(AppPage)));
        });
        for (let i = 0; i < 30 && !host.textContent?.includes('버튼이 너무 작아요'); i++) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        }

        const commentNode = host.querySelector('[data-comment-version="4"]');
        assert.ok(commentNode, `expected comment on version 4; observed ${host.textContent}`);
        assert.ok(commentNode.textContent?.includes('버튼이 너무 작아요'), 'expected invited comment text');
        assert.ok(commentNode.textContent?.includes('Book button (50%, 50%)'), `expected element place; observed ${commentNode.textContent}`);

        const fixBtn = commentNode.querySelector('[data-fix-comment]') as HTMLButtonElement | null;
        assert.ok(fixBtn, 'expected Fix this button');
        await act(async () => { fixBtn.click(); });
        const prepared = host.querySelector('[data-prepared-change]');
        assert.ok(prepared, 'expected prepared change request after one press');
        assert.ok(prepared.textContent?.includes('버튼이 너무 작아요'), 'expected prepared sentence to carry comment');
        assert.ok(prepared.textContent?.includes('Book button (50%, 50%)'), 'expected prepared sentence to carry place');
        ctx.recorder.event('check', { id: 'C1-U1', app: 'booking', version: '4' });

        // 4. E1: Version 4 is replaced by version 5 -> comment stays with version 4 and says «이전 판»
        const v5 = pages.save('booking', 'Booking', '<html><body><button>Book v5</button></body></html>');
        assert.equal(v5.ok, true, 'expected v5 save ok');
        Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { language: 'ko-KR', platform: 'MacIntel' } });

        await act(async () => {
          reactRoot.render(createElement('div'));
        });
        await act(async () => {
          reactRoot.render(createElement(DaemonContext.Provider, { value: ownerDaemon }, createElement(AppPage)));
        });
        for (let i = 0; i < 30 && !host.textContent?.includes('이전 판'); i++) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        }
        const replacedNode = host.querySelector('[data-comment-version="4"]');
        assert.ok(replacedNode, 'expected version 4 comment to remain after version replacement');
        assert.equal(replacedNode.getAttribute('data-comment-id'), storedRaw.comments[0]!.id, 'expected the same pinned comment after version replacement');
        assert.ok(replacedNode.textContent?.includes('버튼이 너무 작아요'), `expected original comment text after version replacement; observed ${replacedNode.textContent}`);
        assert.ok(replacedNode.textContent?.includes('이전 판'), `expected 이전 판 badge; observed ${replacedNode.textContent}`);
        ctx.recorder.event('check', { id: 'E1', replacedVersion: '4', currentVersion: '5' });

        // 5. Unreadable comments store must fail (503), never return empty list
        writeFileSync(join(root, 'app-preview-comments', 'booking.json'), '{not-json');
        const corruptRes = await callServer('/v1/apps/booking/comments', {
          method: 'GET',
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        assert.equal(corruptRes?.status, 503, `expected corrupt store 503, observed ${corruptRes?.status}`);

        return { ok: true };
      } catch (error) {
        return simWorldFailure(
          'Preview comments pinned on a version should be listed with version and place, prepare change on one press, and mark replaced versions as 이전 판',
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        if (mountedRoot) {
          const { act } = requirePwa('react');
          await act(async () => mountedRoot!.unmount());
        }
        if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
        else delete (globalThis as Record<string, unknown>).navigator;
        for (const [key, descriptor] of Object.entries(previousGlobals)) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete (globalThis as Record<string, unknown>)[key];
        }
        if (previousConfig === undefined) resetElanousConfigDir();
        else setElanousConfigDir(previousConfig);
      }
    },
  },
];
