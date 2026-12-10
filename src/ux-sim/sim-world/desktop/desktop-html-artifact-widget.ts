// Done when: an HTML report an agent made shows in the chat as a card with a live preview — in a sandboxed frame that never
//            gets the app's origin (no allow-same-origin) — and two buttons: «Open beside chat» (the report's own file opens
//            in the side panel beside the chat and the chat keeps a one-line stub; a web page opens in the desktop's built-in
//            side browser) and «Full screen» (the report fills the window · Esc returns). A tool's text/html resource link
//            becomes that card; a web search result that merely mentions a .html address does not.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const REPORT = '/v1/artifacts/0123456789abcdef/file';
const WEB_PAGE = 'https://reports.example.com/sample/weekly.html';
// DESKTOP-HTML-WIDGET-INLINE-RENDER — the card reads the report's HTML and draws it as srcdoc (the reader is the scene's).
const read = async () => ({ ok: true, status: 200, contentType: 'text/html', text: async () => '<!doctype html><html><head></head><body><h1>Weekly</h1></body></html>' });
const drawsReport = (frame: Element | null | undefined): boolean =>
  (frame?.getAttribute('srcdoc') ?? '').includes(`<base href="http://127.0.0.1:7777${REPORT}">`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-HTML-ARTIFACT-WIDGET',
  title: 'An agent-made HTML report previews in a sandboxed chat card · opens beside the chat · goes full screen',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:7777/app/chat/', pretendToBeVisual: true });
    const win = dom.window;
    // The desktop app's page: Electron's user agent (the card picks the built-in browser for a web page).
    Object.defineProperty(win.navigator, 'userAgent', { value: 'Mozilla/5.0 Chrome/140 Electron/39.0.0 Safari/537.36', configurable: true });
    const opened: string[] = [];
    (win as unknown as { open: (url: string) => null }).open = (url: string) => { opened.push(url); return null; };
    const DOM_GLOBALS = ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'ShadowRoot', 'getComputedStyle',
      'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver'] as const;
    const g = globalThis as Record<string, unknown>;
    const w = win as unknown as Record<string, unknown>;
    const saved = Object.fromEntries(DOM_GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)]));
    for (const k of DOM_GLOBALS) {
      Object.defineProperty(g, k, { value: typeof w[k] === 'function' && /^[a-z]/.test(k) ? (w[k] as (...a: unknown[]) => unknown).bind(win) : w[k], configurable: true, writable: true });
    }
    g.IS_REACT_ACT_ENVIRONMENT = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PWA's React lives in apps/pwa/node_modules (no root types)
    const { createElement, act } = requirePwa('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createRoot } = requirePwa('react-dom/client') as any;
    const cardModule = '../../../../apps/pwa/src/components/chat/blocks/HtmlArtifactCard.tsx';
    const { HtmlArtifactCard } = await import(cardModule);
    const runtimeModule = '../../../../apps/pwa/src/lib/chat-runtime.ts';
    const { pushToolCards } = await import(runtimeModule);
    const roots: Array<{ unmount(): void }> = [];
    const checks: Array<{ edge: string; expected: string; observed: unknown; ok: boolean }> = [];
    const check = (edge: string, expected: string, ok: boolean, observed: unknown) => { checks.push({ edge, expected, observed, ok }); };
    const mount = async (props: Record<string, unknown>) => {
      const host = win.document.createElement('div');
      win.document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () => { root.render(createElement(HtmlArtifactCard, { read, ...props })); });
      await act(async () => { await new Promise<void>((r) => setTimeout(r, 20)); });
      return host;
    };
    const click = async (el: Element | null | undefined) => {
      if (!el) throw new Error('nothing to click');
      await act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); });
    };
    const settle = async () => { await act(async () => { await new Promise<void>((r) => setTimeout(r, 20)); }); };
    const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    try {
      // The agent team's report (the organ's own file on the daemon).
      const card = await mount({ href: REPORT, title: 'Sample weekly report.html' });
      const frame = card.querySelector('iframe[data-elanous-html-preview]');
      const sandbox = frame?.getAttribute('sandbox') ?? null;
      check('inline sandboxed preview', 'one iframe drawing the report (srcdoc · base = the report file) · sandbox allows scripts · never allow-same-origin · name shown',
        frame !== null && drawsReport(frame) && sandbox !== null && sandbox.includes('allow-scripts')
          && !sandbox.includes('allow-same-origin') && text(card.querySelector('[data-elanous-html-name]')) === 'Sample weekly report.html',
        { src: frame?.getAttribute('src'), sandbox, name: text(card.querySelector('[data-elanous-html-name]')) });

      // «Open beside chat»: the report's own file → the side panel beside the chat; the chat keeps a stub.
      await click(card.querySelector('[data-elanous-html-beside]'));
      await settle();
      const panel = win.document.querySelector('[data-elanous-html-panel]');
      const panelFrame = panel?.querySelector('iframe[data-elanous-html-preview]');
      check('open beside chat (own file)', 'non-modal side panel (no backdrop · not a dialog) holds the report frame (same sandbox · the one frame moved, not copied) · chat shows the stub · no window opened',
        panel?.getAttribute('role') === 'complementary' && panel.getAttribute('aria-modal') === null && win.document.querySelector('[data-slot="sheet-overlay"]') === null
          && drawsReport(panelFrame) && !(panelFrame?.getAttribute('sandbox') ?? 'allow-same-origin').includes('allow-same-origin')
          && card.querySelector('[data-elanous-html-in-panel]') !== null && win.document.querySelectorAll('iframe').length === 1 && opened.length === 0,
        { panel: panel !== null, src: panelFrame?.getAttribute('src'), stub: text(card.querySelector('[data-elanous-html-in-panel]')), opened });
      // The way back sits inside the panel (the panel is modal: the chat behind it is not reachable while it is up).
      await click(win.document.querySelector('[data-elanous-html-panel] [data-elanous-html-panel-back]'));
      await settle();
      check('back to the chat (from inside the panel)', 'panel button closes the panel · stub gone · inline preview back',
        card.querySelector('[data-elanous-html-in-panel]') === null && card.querySelector('iframe[data-elanous-html-preview]') !== null
          && win.document.querySelector('[data-elanous-html-panel] iframe') === null && win.document.querySelectorAll('iframe').length === 1,
        { stub: card.querySelector('[data-elanous-html-in-panel]') !== null });

      // «Full screen»: the report fills the window; focus starts on «Exit full screen» (a key pressed inside the sandboxed
      // report never reaches the app page, so that button is the way back wherever the focus is).
      await click(card.querySelector('[data-elanous-html-fullscreen]'));
      const full = win.document.querySelector('[data-elanous-html-full]');
      const exit = full?.querySelector('[data-elanous-html-exit]');
      check('full screen', 'a full-window layer holds the report frame (the one frame · no second copy) · focus on Exit full screen',
        full !== null && drawsReport(full.querySelector('iframe[data-elanous-html-preview]')) && win.document.querySelectorAll('iframe').length === 1
          && exit !== null && win.document.activeElement === exit,
        { full: full !== null, focus: win.document.activeElement?.getAttribute('data-elanous-html-exit') });
      await click(exit);
      check('Exit full screen button', 'layer gone · inline preview back',
        win.document.querySelector('[data-elanous-html-full]') === null && card.querySelector('iframe[data-elanous-html-preview]') !== null,
        { full: win.document.querySelector('[data-elanous-html-full]') !== null });
      await click(card.querySelector('[data-elanous-html-fullscreen]'));
      await act(async () => { win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      check('Esc leaves full screen', 'layer gone · inline preview back',
        win.document.querySelector('[data-elanous-html-full]') === null && card.querySelector('iframe[data-elanous-html-preview]') !== null,
        { full: win.document.querySelector('[data-elanous-html-full]') !== null });

      // A web page (not the app's own file) → the desktop's built-in side browser.
      const web = await mount({ href: WEB_PAGE });
      await click(web.querySelector('[data-elanous-html-beside]'));
      check('open beside chat (web page)', 'the desktop opens elanous://open-in-browser?url=<page> · no side panel · the card steps down to its stub (its own frame kept hidden · DESKTOP-HTML-WIDGET-INLINE-RENDER r3)',
        opened.length === 1 && opened[0] === `elanous://open-in-browser?url=${encodeURIComponent(WEB_PAGE)}`
          && win.document.querySelectorAll('[data-elanous-html-panel]').length === 0
          && web.querySelector('[data-elanous-html-layer]')?.hasAttribute('hidden') === true
          && text(web.querySelector('[data-elanous-html-in-panel]')).startsWith('Open in the side browser.'),
        { opened, stub: text(web.querySelector('[data-elanous-html-in-panel]')) });

      // A tool's text/html resource link becomes the card; a search result that mentions a .html address does not.
      const fromLink: Array<{ kind: string; href?: string }> = [];
      pushToolCards(fromLink as never, { content: [{ type: 'resource_link', uri: 'https://reports.example.com/r/weekly.html', name: 'weekly.html', mimeType: 'text/html' }] });
      const fromSearch: Array<{ kind: string }> = [];
      pushToolCards(fromSearch as never, { results: [{ title: 'Docs', url: 'https://example.com/guide/index.html', mimeType: 'text/html', snippet: 'See the guide' }] });
      const html = fromLink.filter((b) => b.kind === 'html');
      check('tool output → card only for an HTML artifact', 'resource_link text/html → one html block · a search hit (even with a text/html mime) → none',
        html.length === 1 && html[0]!.href === 'https://reports.example.com/r/weekly.html' && !fromSearch.some((b) => b.kind === 'html'),
        { fromLink, fromSearch });

      for (const entry of checks) ctx.recorder.event('desktop.html-artifact.check', entry);
      const failed = checks.find((entry) => !entry.ok);
      if (failed) return { ok: false, reason: failed.edge, diff: `${failed.edge}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      for (const root of roots) await act(async () => root.unmount());
      for (const k of DOM_GLOBALS) { const d = saved[k]; if (d) Object.defineProperty(g, k, d); else delete g[k]; }
      g.IS_REACT_ACT_ENVIRONMENT = false;
      win.close();
    }
  },
}];
