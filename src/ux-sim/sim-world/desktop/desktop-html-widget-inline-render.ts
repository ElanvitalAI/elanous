// Done when: an agent's HTML report shows its result right in the chat — not an empty box — and the side browser is only for
//            more detail (대표 12-08 23:4x). (1) The card reads the report's HTML and draws it as the frame's srcdoc (sandboxed,
//            never allow-same-origin, <base> at the report's address); (2) the card spans the chat's width and its height
//            follows the page's own reported height between the policy bounds (graphs/policies/desktop-html-widget.yaml ·
//            past the top it scrolls inside); (3) when the HTML cannot be read the card shows the daemon's snapshot PNG
//            (GET /v1/artifacts/<id>/snapshot · drawn once per file version) with «Open beside chat for detail»; a failed
//            snapshot still leaves a line and that button, never a blank; a web page whose HTML another origin refuses gets
//            the same line and button; (4) in the chat a tool's HTML report sits right under the answer — never folded away.
//            mbpo 12-08 실기 결함: W2 the card spans the chat (not the 48rem prose column) and its height is capped at a share
//            of the window · W3 full screen covers the whole window (the desktop's side browser steps aside: cover/uncover) ·
//            W4 closing the side browser brings the preview back · W5 the frame follows light/dark like the side browser ·
//            W7 leaving full screen keeps the same frame (no reload · scroll kept) and the card's place in the chat.
//            Review r2: ① a short page shrinks the card (content height, not the frame's viewport) · ② a web page is never a
//            bare frame (the daemon draws it by address) · ③ nothing drawn → Full screen waits · ④ concurrent snapshot
//            requests share one draw. Review r3: ① the side browser keeps the card's frame (hidden) · ③ the daemon never
//            draws a web address (no SSRF surface) · ④ the real reporter measured in a real Chrome. Review r4: the
//            daemon's own drawing has no network (dead proxy · no name resolution).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const REPORT_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Sample report</title></head><body><h1>Sample weekly report</h1><canvas id="chart"></canvas></body></html>';
const WEB_PAGE = 'https://reports.example.com/sample/weekly.html';

type Read = (href: string, signal: AbortSignal) => Promise<{ ok: boolean; status: number; contentType: string | null; text(): Promise<string> }>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-HTML-WIDGET-INLINE-RENDER',
  title: 'An agent-made HTML report renders its result in the chat (srcdoc · auto height · snapshot fallback · never folded)',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:7777/app/chat/', pretendToBeVisual: true });
    const win = dom.window;
    Object.defineProperty(win.navigator, 'userAgent', { value: 'Mozilla/5.0 Chrome/140 Electron/39.0.0 Safari/537.36', configurable: true });
    (win as unknown as { open: (url: string) => null }).open = () => null;
    const DOM_GLOBALS = ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'ShadowRoot', 'getComputedStyle',
      'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver', 'MessageEvent'] as const;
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
    const messageModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
    const { ChatMessageView } = await import(messageModule);
    const roots: Array<{ unmount(): void }> = [];
    const checks: Array<{ edge: string; expected: string; observed: unknown; ok: boolean }> = [];
    const check = (edge: string, expected: string, ok: boolean, observed: unknown) => { checks.push({ edge, expected, observed, ok }); };
    const mount = async (el: unknown) => {
      const host = win.document.createElement('div');
      win.document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () => { root.render(el); });
      return host;
    };
    const settle = async () => { await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)); }); };
    const click = async (el: Element | null | undefined) => {
      if (!el) throw new Error('nothing to click');
      await act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); });
    };
    const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const reads: string[] = [];
    const okRead: Read = async (href) => { reads.push(href); return { ok: true, status: 200, contentType: 'text/html; charset=utf-8', text: async () => REPORT_HTML }; };
    const deniedRead: Read = async (href) => { reads.push(href); return { ok: false, status: 401, contentType: 'application/json', text: async () => '{}' }; };
    const corsRead: Read = async () => { throw new TypeError('Failed to fetch'); };
    const universe = mkdtempSync(join(tmpdir(), 'html-inline-'));

    try {
      // (1) srcdoc first: the report's own HTML drawn in the card.
      const REPORT = '/v1/artifacts/0123456789abcdef/file';
      const card = await mount(createElement(HtmlArtifactCard, { href: REPORT, title: 'Sample weekly report.html', read: okRead }));
      await settle();
      const article = card.querySelector('[data-elanous-html-card]');
      const frame = card.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null;
      const srcdoc = frame?.getAttribute('srcdoc') ?? '';
      const sandbox = frame?.getAttribute('sandbox') ?? '';
      check('srcdoc path', 'the card read the report and drew its HTML as srcdoc (no src) · <base> = the report address · sandbox allow-scripts without allow-same-origin',
        article?.getAttribute('data-render') === 'srcdoc' && frame !== null && !frame.hasAttribute('src') && srcdoc.includes('Sample weekly report')
          && srcdoc.includes('<base href="http://127.0.0.1:7777/v1/artifacts/0123456789abcdef/file">') && sandbox.includes('allow-scripts')
          && !sandbox.includes('allow-same-origin') && reads[0] === REPORT,
        { render: article?.getAttribute('data-render'), hasSrc: frame?.hasAttribute('src'), sandbox, reads });

      // (2) full width · height follows the page (reported by the injected reporter with this card's token).
      const token = /var t="([^"]+)"/.exec(srcdoc)?.[1] ?? '';
      const post = async (data: unknown) => {
        await act(async () => { win.dispatchEvent(new win.MessageEvent('message', { data, source: frame?.contentWindow ?? null })); });
      };
      const before = frame?.style.height;
      await post({ elanousHtmlHeight: 640, token });
      const at640 = (card.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null)?.style.height;
      await post({ elanousHtmlHeight: 5000, token });
      const at5000 = article?.getAttribute('data-height');
      await post({ elanousHtmlHeight: 20, token: 'another-card' });
      const foreign = article?.getAttribute('data-height');
      const maxH = frame?.style.maxHeight;
      check('W2 height follows the page · capped at the window share', 'cap (2400px) until the page reports · max-height 60vh (policy share of the window) · 640 → 640px · 5000 → 2400 · another card\'s token ignored',
        before === '2400px' && maxH === '60vh' && at640 === '640px' && at5000 === '2400' && foreign === '2400' && token.length > 0,
        { before, maxH, at640, at5000, foreign, token: token.length });
      // review r2 ① — the reporter measures the page's own content: a short page (content 300 · frame viewport 480 so
      // scrollHeight = 480) reports ~300 and the card shrinks; a long page (scrollHeight 5000 > viewport) reports 5000.
      const inlineRenderModule = '../../../../apps/pwa/src/lib/html-inline-render.ts';
      const { CONTENT_HEIGHT_EXPR } = await import(inlineRenderModule) as { CONTENT_HEIGHT_EXPR: string };
      const measure = (scroll: number, bodyBottom: number) => {
        const body = { scrollHeight: scroll, getBoundingClientRect: () => ({ bottom: bodyBottom }) };
        const doc = { documentElement: { scrollHeight: scroll, getBoundingClientRect: () => ({ height: scroll }) }, body };
        // eslint-disable-next-line no-new-func -- the reporter's own expression, run against a stub page
        return new Function('document', 'window', 'getComputedStyle', `return ${CONTENT_HEIGHT_EXPR}`)(doc, { innerHeight: 480, scrollY: 0 }, () => ({ marginBottom: '8px' })) as number;
      };
      const shortH = measure(480, 300);
      const longH = measure(5000, 4990);
      await post({ elanousHtmlHeight: shortH, token });
      const shrunk = (card.querySelector('iframe[data-elanous-html-preview]') as HTMLIFrameElement | null)?.style.height;
      check('r2① short page shrinks the card', 'short page → reporter says 308 (body bottom + margin, not the 480 viewport) → frame 308px · long page → 5000',
        shortH === 308 && longH === 5000 && shrunk === '308px', { shortH, longH, shrunk });
      await post({ elanousHtmlHeight: 5000, token });

      // review r3 ④ — the real reporter (srcdocWithReporter's own script) in a real Chrome: a 300px page in a 480px-tall window
      // reports 316 (body + margins), a 5000px page reports 5016. Chrome is part of this scene's world (the daemon's snapshot
      // needs it too); a host without it records the skip instead of passing silently.
      const { srcdocWithReporter } = await import(inlineRenderModule) as { srcdocWithReporter: (h: string, o: { base: string; token: string }) => string };
      const { discoverChromeBinary } = await import('../../../browser-cdp/client.js');
      const chrome = discoverChromeBinary();
      const realHeights: Record<string, number | null> = {};
      if (chrome) {
        const { spawnSync } = await import('node:child_process');
        for (const [name, body] of [['short', '<div style="height:300px">x</div>'], ['long', '<div style="height:5000px">x</div>']] as const) {
          const page = srcdocWithReporter(`<!doctype html><html><head></head><body style="margin:8px">${body}<script>addEventListener('message',function(e){if(e.data&&e.data.token==='t')document.body.setAttribute('data-h',String(e.data.elanousHtmlHeight))})</script></body></html>`, { base: 'about:blank', token: 't' });
          const file = join(universe, `reporter-${name}.html`);
          writeFileSync(file, page);
          const run = spawnSync(chrome, ['--headless=new', '--disable-gpu', `--user-data-dir=${join(universe, `chrome-${name}`)}`, '--window-size=900,480', '--virtual-time-budget=2000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
          const m = /data-h="(\d+)"/.exec(run.stdout ?? '');
          realHeights[name] = m ? Number(m[1]) : null;
        }
      }
      check('r3④ the real reporter in a real Chrome', 'short page → 316 · long page → 5016 (the injected script itself, not a stub) · no Chrome on this host → recorded skip',
        chrome ? realHeights.short === 316 && realHeights.long === 5016 : true,
        chrome ? realHeights : { skipped: 'no Chrome on this host' });

      // W2 width: the card is full width and a message carrying it leaves the 48rem prose column (globals.css · :has).
      const css = readFileSync(new URL('../../../../apps/pwa/src/app/globals.css', import.meta.url), 'utf8');
      check('W2 card spans the chat', 'card w-full max-w-none · globals.css lifts the prose column for a message body that has an HTML card and keeps the prose at 48rem',
        (article?.className ?? '').includes('w-full') && (article?.className ?? '').includes('max-w-none')
          && css.includes('[data-elanous-message-body]:has([data-elanous-html-card]) { max-width: none; }')
          && css.includes('[data-elanous-message-body]:has([data-elanous-html-card]) > * > *:not([data-elanous-html-card]):not(:has([data-elanous-html-card])) { max-width: 48rem; }'),
        { className: article?.className });
      // W5: the frame follows the person's light/dark (like the side browser) — no forced white page.
      check('W5 same theme as the side browser', 'iframe color-scheme «light dark» · no bg-white',
        frame?.style.colorScheme === 'light dark' && !(frame?.className ?? '').includes('bg-white'),
        { colorScheme: frame?.style.colorScheme, className: frame?.className });

      // W3 + W7: full screen covers the window (the desktop hears «cover» → its side browser steps aside · «uncover» after),
      // the same frame element moves (no reload · scroll kept) and the card keeps its height in the chat meanwhile.
      const lines: string[] = [];
      const realLog = console.log;
      console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
      let fullLayer: Element | null = null; let fullClass = ''; let placeholder: Element | null = null; let fullFrame: Element | null = null;
      try {
        await click(card.querySelector('[data-elanous-html-fullscreen]'));
        fullLayer = win.document.querySelector('[data-elanous-html-full]');
        fullClass = fullLayer?.className ?? '';
        fullFrame = fullLayer?.querySelector('iframe[data-elanous-html-preview]') ?? null;
        placeholder = card.querySelector('[data-elanous-html-placeholder]');
        await act(async () => { win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      } finally { console.log = realLog; }
      const afterFrame = card.querySelector('iframe[data-elanous-html-preview]');
      check('W3 full screen covers the window', 'a fixed full-window layer · the desktop console hears cover on entry and uncover on exit',
        fullLayer !== null && fullClass.includes('fixed inset-0')
          && lines.includes('elanous-browser-widget {"kind":"cover"}') && lines.includes('elanous-browser-widget {"kind":"uncover"}')
          && lines.indexOf('elanous-browser-widget {"kind":"cover"}') < lines.indexOf('elanous-browser-widget {"kind":"uncover"}'),
        { layer: fullClass, lines });
      check('W7 leaving full screen keeps the page', 'the full-screen frame IS the card\'s frame (same element before · during · after — no reload) · a placeholder of the card\'s height holds its place in the chat meanwhile',
        frame !== null && fullFrame === frame && afterFrame === frame && placeholder !== null
          && (placeholder as HTMLElement).style.height === '2400px' && card.querySelector('[data-elanous-html-placeholder]') === null,
        { sameDuring: fullFrame === frame, sameAfter: afterFrame === frame, placeholder: (placeholder as HTMLElement | null)?.style.height });

      // (3) the HTML cannot be read (credential · CSP · remote daemon) → the daemon's snapshot + «Open beside chat for detail».
      const denied = await mount(createElement(HtmlArtifactCard, { href: '/v1/artifacts/fedcba9876543210/file', title: 'report.html', read: deniedRead }));
      await settle();
      const snapImg = denied.querySelector('[data-elanous-html-snapshot] img');
      const detail = denied.querySelector('[data-elanous-html-detail]');
      check('snapshot fallback', 'render=snapshot · <img src=/v1/artifacts/<id>/snapshot> · «Open beside chat for detail» · no empty frame',
        denied.querySelector('[data-elanous-html-card]')?.getAttribute('data-render') === 'snapshot' && snapImg?.getAttribute('src') === '/v1/artifacts/fedcba9876543210/snapshot'
          && text(detail) === 'Open beside chat for detail' && denied.querySelector('iframe') === null,
        { render: denied.querySelector('[data-elanous-html-card]')?.getAttribute('data-render'), img: snapImg?.getAttribute('src'), detail: text(detail) });
      await click(detail);
      check('detail opens beside', 'the snapshot\'s button opens the report beside the chat (side panel) · the card keeps its stub',
        win.document.querySelector('[data-elanous-html-panel]') !== null && denied.querySelector('[data-elanous-html-in-panel]') !== null,
        { panel: win.document.querySelector('[data-elanous-html-panel]') !== null });
      await click(win.document.querySelector('[data-elanous-html-panel-back]'));
      await act(async () => { denied.querySelector('[data-elanous-html-snapshot] img')?.dispatchEvent(new win.Event('error')); });
      check('snapshot failed too', 'render=unavailable · a line saying so and the detail button — never a blank box',
        denied.querySelector('[data-elanous-html-card]')?.getAttribute('data-render') === 'unavailable'
          && text(denied.querySelector('[data-elanous-html-fallback]')).startsWith('The report could not be shown here.') && denied.querySelector('[data-elanous-html-detail]') !== null,
        { render: denied.querySelector('[data-elanous-html-card]')?.getAttribute('data-render'), line: text(denied.querySelector('[data-elanous-html-fallback]')) });
      // review r2 ③ — nothing drawn = «Full screen» waits (it would only move the side browser aside over an empty layer).
      const fullBtn = denied.querySelector('[data-elanous-html-fullscreen]') as HTMLButtonElement | null;
      const coverLines: string[] = [];
      const logBefore = console.log;
      console.log = (...a: unknown[]) => { coverLines.push(a.map(String).join(' ')); };
      try { await click(fullBtn); } finally { console.log = logBefore; }
      check('r2③ nothing drawn → Full screen waits', 'the Full screen button is disabled · a click opens no full-window layer and tells the desktop nothing (no cover)',
        fullBtn?.disabled === true && win.document.querySelector('[data-elanous-html-full]') === null && !coverLines.some((l) => l.includes('"cover"')),
        { disabled: fullBtn?.disabled, layer: win.document.querySelector('[data-elanous-html-full]') !== null, coverLines });

      // review r2 ② / r3 — a web page whose HTML another origin will not hand over (CORS) — or that refuses framing — is never a
      // bare frame (it could sit there empty) and the daemon never opens the address (no SSRF surface): one line + the side
      // browser button.
      const web = await mount(createElement(HtmlArtifactCard, { href: WEB_PAGE, read: corsRead }));
      await settle();
      check('r2② web page → a line and the side browser button, never a bare frame', 'render=unavailable · no iframe · no daemon picture · «The report could not be shown here.» · «Open beside chat for detail»',
        web.querySelector('[data-elanous-html-card]')?.getAttribute('data-render') === 'unavailable'
          && web.querySelector('iframe') === null && web.querySelector('img') === null
          && text(web.querySelector('[data-elanous-html-fallback]')).startsWith('The report could not be shown here.') && web.querySelector('[data-elanous-html-detail]') !== null,
        { render: web.querySelector('[data-elanous-html-card]')?.getAttribute('data-render'), line: text(web.querySelector('[data-elanous-html-fallback]')) });

      // W4: the report went to the side browser; the person closes it (✕) → the card shows its preview again.
      await click(web.querySelector('[data-elanous-html-beside]'));
      const stubbed = web.querySelector('[data-elanous-html-card]')?.getAttribute('data-where');
      const side = async (open: boolean) => { await act(async () => { win.dispatchEvent(new win.CustomEvent('elanous:desktop-browser', { detail: { open } })); }); };
      await side(true);
      const whileOpen = web.querySelector('[data-elanous-html-card]')?.getAttribute('data-where');
      await side(false);
      const afterClose = web.querySelector('[data-elanous-html-card]')?.getAttribute('data-where');
      check('W4 side browser closed → preview back', 'beside → stub (browser) · stays while the side browser is open · its ✕ (open=false) → the card is back (here: its line + button)',
        stubbed === 'browser' && whileOpen === 'browser' && afterClose === 'card' && web.querySelector('[data-elanous-html-fallback]') !== null,
        { stubbed, whileOpen, afterClose });

      // review r3 ① — a report drawn in place that goes to the side browser keeps its own frame (hidden), and comes back as
      // the same frame (no reload · scroll kept) when the side browser closes.
      const live = await mount(createElement(HtmlArtifactCard, { href: 'https://reports.example.com/sample/live.html', read: okRead }));
      await settle();
      const liveFrame = live.querySelector('iframe[data-elanous-html-preview]');
      await click(live.querySelector('[data-elanous-html-beside]'));
      const hiddenLayer = live.querySelector('[data-elanous-html-layer]');
      const duringFrame = live.querySelector('iframe[data-elanous-html-preview]');
      const hiddenNow = hiddenLayer?.hasAttribute('hidden') === true;
      await side(true);
      await side(false);
      const backFrame = live.querySelector('iframe[data-elanous-html-preview]');
      check('r3① side browser keeps the frame', 'beside (side browser) → the layer stays mounted but hidden with the same iframe · side browser ✕ → the same iframe shows again (no reload)',
        liveFrame !== null && duringFrame === liveFrame && hiddenNow && backFrame === liveFrame
          && live.querySelector('[data-elanous-html-layer]')?.hasAttribute('hidden') === false,
        { sameDuring: duringFrame === liveFrame, hiddenNow, sameAfter: backFrame === liveFrame });

      // (4) In the chat (the desktop chat renders every message «minimal»): a tool's HTML report sits right under the answer.
      const chat = await mount(createElement(ChatMessageView, { minimal: true, message: {
        id: 'm1', role: 'assistant', timestamp: 1_700_000_000_000, text: 'The weekly report is ready.', finalTextStart: 0,
        blocks: [
          { kind: 'tool_use', id: 't1', name: 'write_report', status: 'done', args: {} },
          { kind: 'html', href: '/v1/artifacts/0123456789abcdef/file', title: 'weekly.html' },
          { kind: 'text', text: 'The weekly report is ready.' },
        ],
      } }));
      await settle();
      const chatCard = chat.querySelector('[data-elanous-html-card]');
      const folded = chatCard?.closest('details') ?? null;
      const answerAt = Array.from(chat.querySelectorAll('*')).findIndex((el) => el.textContent?.trim() === 'The weekly report is ready.');
      const cardAt = chatCard ? Array.from(chat.querySelectorAll('*')).indexOf(chatCard) : -1;
      check('in the chat · right under the answer', 'the minimal chat message shows the HTML card (not inside the steps fold) after the answer text',
        chatCard !== null && folded === null && answerAt >= 0 && cardAt > answerAt,
        { card: chatCard !== null, folded: folded !== null, answerAt, cardAt });

      // The daemon's snapshot: drawn once per file version, served as PNG; not for a non-HTML file.
      const { artifactSnapshot } = await import('../../../work-canvas/artifact-snapshot.js');
      const { handleWorkCanvas } = await import('../../../work-canvas/work-canvas-api.js');
      const { createArtifactsLedger } = await import('../../../work-canvas/artifacts-ledger.js');
      const { workCanvasPolicy } = await import('../../../work-canvas/work-policy.js');
      const policy = workCanvasPolicy();
      const artifactsDir = join(universe, 'artifacts');
      mkdirSync(artifactsDir, { recursive: true });
      const ledger = createArtifactsLedger(artifactsDir, policy);
      const htmlFile = join(universe, 'weekly.html');
      writeFileSync(htmlFile, REPORT_HTML);
      const csvFile = join(universe, 'rows.csv');
      writeFileSync(csvFile, 'a,b\n1,2\n');
      const reg = (id: string, file: string) => ({ v: 1, type: 'artifact.registered', at: new Date().toISOString(), organ: 'sample-organ', gen: null, project: null, node: null, dept: null, owner: null, color: null, artifact: { id }, file }) as never;
      ledger.register([reg('weekly', htmlFile), reg('rows', csvFile)]);
      const list = ledger.list({});
      const htmlId = list.find((v: { ref: string }) => v.ref === 'weekly')!.id;
      const csvId = list.find((v: { ref: string }) => v.ref === 'rows')!.id;
      let draws = 0;
      const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
      const snapPolicy = { widthPx: 1280, heightPx: 1600, settleMs: 10, timeoutMs: 1000, cacheDir: 'snapshots', cacheMaxFiles: 200 };
      const snapshot = (file: string) => artifactSnapshot(file, artifactsDir, { policy: snapPolicy, draw: async (_f: string, out: string) => { draws += 1; writeFileSync(out, PNG); return true; } });
      const deps = { authorize: () => true, store: {} as never, ledger, policy, graphRunsDir: join(universe, 'graph-runs'), snapshot };
      const first = await handleWorkCanvas(new Request(`http://127.0.0.1/v1/artifacts/${htmlId}/snapshot`), deps);
      const second = await handleWorkCanvas(new Request(`http://127.0.0.1/v1/artifacts/${htmlId}/snapshot`), deps);
      const csv = await handleWorkCanvas(new Request(`http://127.0.0.1/v1/artifacts/${csvId}/snapshot`), deps);
      const none = await handleWorkCanvas(new Request(`http://127.0.0.1/v1/artifacts/${htmlId}/snapshot`), { ...deps, snapshot: async () => null });
      // review r2 ④ — concurrent requests for a new version share one draw (no temp-file race).
      writeFileSync(htmlFile, `${REPORT_HTML}<!-- v2 -->`);
      let slowDraws = 0;
      const slow = (file: string) => artifactSnapshot(file, artifactsDir, { policy: snapPolicy, draw: async (_t: string, out: string) => { slowDraws += 1; await new Promise((r) => setTimeout(r, 30)); writeFileSync(out, PNG); return true; } });
      const together = await Promise.all([1, 2, 3].map(() => handleWorkCanvas(new Request(`http://127.0.0.1/v1/artifacts/${htmlId}/snapshot`), { ...deps, snapshot: slow })));
      check('r2④ concurrent snapshot requests share one draw', 'three at once → all 200 · one draw',
        together.every((r) => r?.status === 200) && slowDraws === 1,
        { statuses: together.map((r) => r?.status), slowDraws });
      // review r3 ③ (SSRF) — the daemon has no route that opens an address a page named: web-snapshot is not served and the
      // drawer is never asked for anything but the registered artifact file.
      const drawnTargets: string[] = [];
      const watching = { ...deps, snapshot: (file: string) => artifactSnapshot(file, artifactsDir, { policy: snapPolicy, draw: async (t: string, out: string) => { drawnTargets.push(t); writeFileSync(out, PNG); return true; } }) };
      const ssrf: Record<string, number | undefined> = {};
      for (const bad of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:7777/v1/artifacts', 'https://reports.example.com/bounce']) {
        ssrf[bad] = (await handleWorkCanvas(new Request(`http://127.0.0.1/v1/artifacts/web-snapshot?url=${encodeURIComponent(bad)}`), watching))?.status;
      }
      check('r3③ no web address is ever drawn by the daemon (SSRF)', 'web-snapshot?url=<metadata · loopback · public> → 404 · the drawer asked for nothing',
        Object.values(ssrf).every((st) => st === 404) && drawnTargets.length === 0,
        { ssrf, drawnTargets });
      // review r4 — the daemon's own drawing of an artifact gets no network: a report that reaches for loopback / localhost /
      // metadata draws, and nothing on the host is ever asked (real Chrome · skipped and recorded when the host has none).
      let netHits = -1; let netPng = false;
      if (chrome) {
        let hits = 0;
        const http = await import('node:http');
        const server = http.createServer((_q, a) => { hits += 1; a.end('x'); });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        const port = (server.address() as { port: number }).port;
        const probe = join(universe, 'reach-out.html');
        writeFileSync(probe, `<html><body><h1>report</h1><img src="http://127.0.0.1:${port}/a.png"><img src="http://localhost:${port}/b.png"><script>fetch('http://127.0.0.1:${port}/api').catch(function(){});new Image().src='http://169.254.169.254/latest/meta-data/'</script></body></html>`);
        const realPng = await artifactSnapshot(probe, join(universe, 'net-check'), { policy: { ...snapPolicy, settleMs: 1500, timeoutMs: 30_000 } });
        netPng = realPng !== null;
        netHits = hits;
        await new Promise<void>((r) => server.close(() => r()));
      }
      check('r4 the snapshot renderer has no network', 'a report reaching for loopback · localhost · metadata is drawn (PNG) and the host listener is hit 0 times · no Chrome → recorded skip',
        chrome ? netPng && netHits === 0 : true, chrome ? { netPng, netHits } : { skipped: 'no Chrome on this host' });
      const bytes = first ? Buffer.from(await first.arrayBuffer()) : Buffer.alloc(0);
      check('daemon snapshot endpoint', '200 image/png (the drawn bytes) · drawn once per file version (second call cached) · a csv → 404 · cannot draw → 404 snapshot-unavailable',
        first?.status === 200 && first.headers.get('content-type') === 'image/png' && bytes.equals(PNG) && second?.status === 200 && draws === 1
          && csv?.status === 404 && none?.status === 404,
        { first: first?.status, type: first?.headers.get('content-type'), draws, csv: csv?.status, none: none?.status });

      for (const entry of checks) ctx.recorder.event('desktop.html-inline.check', entry);
      const failed = checks.find((entry) => !entry.ok);
      if (failed) return { ok: false, reason: failed.edge, diff: `${failed.edge}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      for (const root of roots) await act(async () => root.unmount());
      for (const k of DOM_GLOBALS) { const d = saved[k]; if (d) Object.defineProperty(g, k, d); else delete g[k]; }
      g.IS_REACT_ACT_ENVIRONMENT = false;
      win.close();
      rmSync(universe, { recursive: true, force: true });
    }
  },
}];
