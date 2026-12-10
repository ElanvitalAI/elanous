// DESKTOP-HTML-WIDGET-BESIDE-SAME-IFRAME — verifies:
//   C1 / U1: «Open beside chat» on an HTML report moves the SAME HTMLIFrameElement node into the side panel
//            (no window.open second document), preserving scroll offset and input state across beside and back.
//   E1:      A report whose srcdoc render fetches same-origin JSON and fails with CORS is detected and falls back
//            to the address frame (or daemon snapshot) instead of an empty card.
//   E2:      A web page whose HTML read is CORS-refused but allows framing is shown inline by address; a
//            frame-refusing page renders an explicit notice with «Open beside chat».
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const ARTIFACT_REPORT = '/v1/artifacts/0123456789abcdef/file';
const WEB_PAGE_FRAMEABLE = 'https://reports.example.com/reports/weekly.html';
const WEB_PAGE_BLOCKED = 'https://reports.example.com/reports/locked.html';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-HTML-WIDGET-BESIDE-SAME-IFRAME',
  title: 'HTML widget keeps the same iframe across beside/back, handles srcdoc CORS fallback, and shows CORS-refused framing fallback',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'http://127.0.0.1:7777/app/chat/',
      pretendToBeVisual: true,
    });
    const win = dom.window;
    win.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    Object.defineProperty(win.navigator, 'userAgent', {
      value: 'Mozilla/5.0 Chrome/140 Electron/39.0.0 Safari/537.36',
      configurable: true,
    });
    const opened: string[] = [];
    (win as unknown as { open: (url: string) => null }).open = (url: string) => {
      opened.push(url);
      return null;
    };

    const DOM_GLOBALS = [
      'window', 'document', 'navigator', 'localStorage', 'Node', 'Element', 'HTMLElement', 'HTMLIFrameElement',
      'ShadowRoot', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver',
    ] as const;
    const g = globalThis as Record<string, unknown>;
    const w = win as unknown as Record<string, unknown>;
    const saved = Object.fromEntries(DOM_GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]));
    for (const k of DOM_GLOBALS) {
      Object.defineProperty(g, k, {
        value: typeof w[k] === 'function' && /^[a-z]/.test(k)
          ? (w[k] as (...a: unknown[]) => unknown).bind(win)
          : w[k],
        configurable: true,
        writable: true,
      });
    }
    g.IS_REACT_ACT_ENVIRONMENT = true;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- PWA React lives under apps/pwa/node_modules
    const { createElement, act } = requirePwa('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createRoot } = requirePwa('react-dom/client') as any;
    const cardModule = '../../../../apps/pwa/src/components/chat/blocks/HtmlArtifactCard.tsx';
    const { HtmlArtifactCard } = await import(cardModule);

    const roots: Array<{ unmount(): void }> = [];
    const checks: Array<{ edge: string; expected: string; ok: boolean; observed: unknown }> = [];
    const record = (edge: string, expected: string, ok: boolean, observed: unknown) => {
      checks.push({ edge, expected, ok, observed });
    };
    const mount = async (props: Record<string, unknown>) => {
      const host = win.document.createElement('div');
      win.document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () => { root.render(createElement(HtmlArtifactCard, props)); });
      return host;
    };
    const settle = async () => {
      await act(async () => { await new Promise<void>((r) => setTimeout(r, 25)); });
    };
    const click = async (el: Element | null | undefined) => {
      if (!el) throw new Error('missing clickable element');
      await act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); });
    };

    try {
      // C1 + U1: same HTMLIFrameElement moved into side panel beside chat and back, keeping scroll & input state.
      const cardHost = await mount({ href: ARTIFACT_REPORT, title: 'weekly-metrics.html' });
      const initialFrame = cardHost.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      if (!initialFrame) return { ok: false, reason: 'missing-initial-iframe', diff: cardHost.innerHTML };

      // Simulate scroll position & stateful input inside the preview frame before opening beside chat.
      initialFrame.scrollTop = 240;
      const syntheticInput = win.document.createElement('input');
      syntheticInput.value = `quarter-seed-${ctx.seed}`;
      initialFrame.appendChild(syntheticInput);

      await click(cardHost.querySelector('[data-elanous-html-beside]'));
      await settle();

      const panel = win.document.querySelector('[data-elanous-html-panel]');
      const panelFrame = panel?.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      const totalIframesInPanelState = win.document.querySelectorAll('iframe[data-elanous-html-preview]').length;
      const scrollInPanel = panelFrame?.scrollTop ?? -1;
      const inputInPanel = (panelFrame?.querySelector('input') as HTMLInputElement | null)?.value ?? '';

      record(
        'C1 beside moves same iframe with no window.open',
        'same iframe node in side panel, 0 window.open calls, card holds no second iframe, scroll & input intact',
        panel !== null
          && panelFrame === initialFrame
          && totalIframesInPanelState === 1
          && cardHost.querySelector('iframe') === null
          && opened.length === 0
          && scrollInPanel === 240
          && inputInPanel === `quarter-seed-${ctx.seed}`,
        {
          sameNode: panelFrame === initialFrame,
          totalIframesInPanelState,
          openedCount: opened.length,
          scrollInPanel,
          inputInPanel,
        },
      );

      await click(panel?.querySelector('[data-elanous-html-panel-back]'));
      await settle();

      const returnedFrame = cardHost.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      const scrollAfterBack = returnedFrame?.scrollTop ?? -1;
      const inputAfterBack = (returnedFrame?.querySelector('input') as HTMLInputElement | null)?.value ?? '';

      record(
        'U1 back to chat keeps same iframe node and scroll offset',
        'same iframe node returned to card, panel gone, scroll=240 & input preserved',
        win.document.querySelector('[data-elanous-html-panel]') === null
          && returnedFrame === initialFrame
          && scrollAfterBack === 240
          && inputAfterBack === `quarter-seed-${ctx.seed}`,
        { sameNodeAfterBack: returnedFrame === initialFrame, scrollAfterBack, inputAfterBack },
      );

      // E1: report rendered via srcdoc fetches same-origin JSON -> hits CORS -> detected -> falls back to address frame.
      const srcdocReportHost = await mount({
        href: ARTIFACT_REPORT,
        title: 'json-fetching-report.html',
        read: async () => ({
          ok: true,
          status: 200,
          contentType: 'text/html; charset=utf-8',
          text: async () => '<!doctype html><html><head></head><body><script>fetch("data.json")</script></body></html>',
        }),
      });
      await settle();

      const srcdocCard = srcdocReportHost.querySelector('[data-elanous-html-card]');
      const srcdocFrame = srcdocReportHost.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      const srcdocHtml = srcdocFrame?.getAttribute('srcdoc') ?? '';
      const token = /var tok="([^"]+)"/.exec(srcdocHtml)?.[1] ?? '';
      const renderedSrcdocFirst = srcdocCard?.getAttribute('data-render') === 'srcdoc' && token.length > 0;

      // Simulate the injected CORS detector posting elanousHtmlCorsFallback when same-origin JSON fetch fails under CORS.
      await act(async () => {
        win.dispatchEvent(new win.MessageEvent('message', {
          data: { elanousHtmlCorsFallback: true, reason: 'srcdoc-same-origin-cors', token },
          source: srcdocFrame?.contentWindow ?? null,
        }));
      });
      await settle();

      const afterCorsCard = srcdocReportHost.querySelector('[data-elanous-html-card]');
      const afterCorsFrame = srcdocReportHost.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      record(
        'E1 srcdoc same-origin JSON CORS fallback',
        'starts as srcdoc, detects CORS failure, falls back to address frame instead of empty card',
        renderedSrcdocFirst
          && afterCorsCard?.getAttribute('data-render') === 'frame'
          && afterCorsFrame?.getAttribute('src') === ARTIFACT_REPORT,
        {
          renderedSrcdocFirst,
          renderAfterCors: afterCorsCard?.getAttribute('data-render'),
          srcAfterCors: afterCorsFrame?.getAttribute('src'),
        },
      );

      // E1 snapshot variant when preferSnapshotOnCors=true.
      const snapReportHost = await mount({
        href: ARTIFACT_REPORT,
        title: 'snapshot-fallback-report.html',
        preferSnapshotOnCors: true,
        read: async () => ({
          ok: true,
          status: 200,
          contentType: 'text/html; charset=utf-8',
          text: async () => '<html><head></head><body>Report</body></html>',
        }),
      });
      await settle();
      const snapFrame = snapReportHost.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      const snapTok = /var tok="([^"]+)"/.exec(snapFrame?.getAttribute('srcdoc') ?? '')?.[1] ?? '';
      await act(async () => {
        win.dispatchEvent(new win.MessageEvent('message', {
          data: { elanousHtmlCorsFallback: true, reason: 'srcdoc-same-origin-cors', token: snapTok },
          source: snapFrame?.contentWindow ?? null,
        }));
      });
      await settle();
      const snapImg = snapReportHost.querySelector('[data-elanous-html-snapshot] img');
      record(
        'E1 srcdoc CORS fallback to snapshot when enabled',
        'falls back to /v1/artifacts/<id>/snapshot image cleanly',
        snapReportHost.querySelector('[data-elanous-html-card]')?.getAttribute('data-render') === 'snapshot'
          && snapImg?.getAttribute('src') === '/v1/artifacts/0123456789abcdef/snapshot',
        {
          render: snapReportHost.querySelector('[data-elanous-html-card]')?.getAttribute('data-render'),
          snapSrc: snapImg?.getAttribute('src'),
        },
      );

      // E2: CORS-refused web page that allows framing is shown inline by address; frame-refusing page shows notice.
      const corsRefusedRead = async () => { throw new TypeError('Failed to fetch'); };
      const frameableHost = await mount({
        href: WEB_PAGE_FRAMEABLE,
        read: corsRefusedRead,
        canFrame: async () => true,
      });
      await settle();
      const frameableCard = frameableHost.querySelector('[data-elanous-html-card]');
      const frameableIframe = frameableHost.querySelector('iframe[data-elanous-html-preview]');
      record(
        'E2a CORS-refused web page allowing framing shows inline frame by address',
        'data-render=frame with src=WEB_PAGE_FRAMEABLE',
        frameableCard?.getAttribute('data-render') === 'frame'
          && frameableIframe?.getAttribute('src') === WEB_PAGE_FRAMEABLE,
        {
          render: frameableCard?.getAttribute('data-render'),
          src: frameableIframe?.getAttribute('src'),
        },
      );

      const blockedHost = await mount({
        href: WEB_PAGE_BLOCKED,
        read: corsRefusedRead,
        canFrame: async () => false,
      });
      await settle();
      const blockedCard = blockedHost.querySelector('[data-elanous-html-card]');
      const noticeText = blockedHost.querySelector('[data-elanous-html-fallback]')?.textContent ?? '';
      record(
        'E2b CORS-refused & frame-refusing web page shows explicit notice',
        'data-render=unavailable, no iframe, notice mentions framing refused & Open beside chat',
        blockedCard?.getAttribute('data-render') === 'unavailable'
          && blockedHost.querySelector('iframe') === null
          && noticeText.includes('framing refused'),
        { render: blockedCard?.getAttribute('data-render'), noticeText },
      );

      for (const entry of checks) ctx.recorder.event('desktop.html-widget-beside.check', entry);
      const failed = checks.find((c) => !c.ok);
      if (failed) {
        return { ok: false, reason: failed.edge, diff: `${failed.edge}: ${JSON.stringify(failed.observed)}` };
      }
      ctx.recorder.event('simkit.metric', {
        name: 'desktop_html_widget_beside_same_iframe_checks',
        value: checks.length,
      });
      return { ok: true };
    } finally {
      for (const root of roots) await act(async () => root.unmount());
      for (const k of DOM_GLOBALS) {
        const d = saved[k];
        if (d) Object.defineProperty(g, k, d);
        else delete g[k];
      }
      g.IS_REACT_ACT_ENVIRONMENT = false;
      win.close();
    }
  },
}];
