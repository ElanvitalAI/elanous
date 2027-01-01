// DESKTOP-OVERVIEW-GRID scenes — render a desktop page component in a JSDOM window against a fake daemon client (the
// requests it makes are recorded). Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

// The PWA's React, loaded from apps/pwa (the root project carries no React types — only the calls used here are typed).
type ReactLike = { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; act: (fn: () => Promise<void>) => Promise<void> };
type ReactDomClientLike = { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export interface RenderedPage {
  readonly doc: Document;
  readonly window: JSDOM['window'];
  readonly requests: Array<{ path: string; method: string; body?: unknown }>;
  readonly act: (fn: () => Promise<void> | void) => Promise<void>;
  readonly update?: (props: Record<string, unknown>) => Promise<void>;
  readonly settle: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export async function renderPwa(
  modulePath: string,
  exportName: string,
  answer: (path: string, method: string, body: unknown, signal?: AbortSignal | null) => unknown,
  props: Record<string, unknown> = {},
  opts: { readonly url?: string; readonly userAgent?: string; readonly sessionId?: string; readonly pretendToBeVisual?: boolean;
    /** What this person's browser already remembers when the page starts. */
    readonly localStorage?: Readonly<Record<string, string>>;
    /** What the page sends over the chat connection (absent = the page has no connectAcp). */
    readonly acpSend?: (method: string, params: unknown) => unknown;
    readonly titleBarBridge?: unknown; readonly wrapTitleBar?: boolean; readonly terminalClient?: { connectAcp: (...args: never[]) => unknown }; readonly terminalBaseUrl?: string } = {},
): Promise<RenderedPage> {
  const component = (await import(modulePath))[exportName];
  const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
  const { DaemonContext } = await import(providerModule);
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: opts.url ?? 'http://device/app/overview/', pretendToBeVisual: opts.pretendToBeVisual ?? false });
  if (!dom.window.HTMLElement.prototype.scrollTo) {
    dom.window.HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
      const top = typeof options === 'number' ? y : options?.top;
      if (top !== undefined) this.scrollTop = top;
    };
  }
  if (opts.titleBarBridge) Object.defineProperty(dom.window, 'elanousTitleBar', { value: opts.titleBarBridge, configurable: true });
  if (opts.userAgent) Object.defineProperty(dom.window.navigator, 'userAgent', { value: opts.userAgent, configurable: true });
  dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
  for (const [key, value] of Object.entries(opts.localStorage ?? {})) dom.window.localStorage.setItem(key, value);
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const oldRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const oldCancelRaf = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
  const oldFetch = globalThis.fetch;
  if (opts.terminalClient) {
    dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (fn: () => void) => setTimeout(fn, 16) });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) });
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => String(input) === '/app/libghostty/ghostty-vt.wasm' ? Promise.reject(new Error('synthetic display')) : oldFetch(input, init)) as typeof fetch;
  }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  // the page reads `navigator` (desktop window or browser tab): the runtime's own navigator must not answer for the page
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  // the shared Button asks whether its element is an HTMLElement
  const oldHtmlElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true, writable: true });
  // react-dom decides at load whether the page has DOM events (onChange rides `input` only then): load it after the window exists.
  const { createElement, act } = requirePwa('react') as ReactLike;
  const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
  const requests: RenderedPage['requests'] = [];
  const fetchJson = async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ path, method, ...(body !== undefined ? { body } : {}) });
    const value = await answer(path, method, body, init?.signal);
    if (value instanceof Error) throw value;
    return value;
  };
  const client = {
    fetchJson,
    ...(opts.terminalClient ? { connectAcp: opts.terminalClient.connectAcp.bind(opts.terminalClient) } : opts.acpSend ? { connectAcp: () => ({ send: async (method: string, params: unknown) => opts.acpSend!(method, params) }) } : {}),
    fetchResponse: async (path: string, init?: RequestInit) => Response.json(await fetchJson(path, init)),
  };
  const root = createRoot(dom.window.document.getElementById('root')!);
  const wrappedAct = async (fn: () => Promise<void> | void) => { await act(async () => { await fn(); }); };
  const settle = async () => { for (let i = 0; i < 3; i++) await wrappedAct(() => new Promise((r) => setTimeout(r, 0))); };
  const titleModule = '../../../../apps/pwa/src/components/shell/WindowTitleLine.tsx';
  const TitleProvider = opts.wrapTitleBar ? (await import(titleModule)).WindowTitleLineProvider : null;
  const update = async (next: Record<string, unknown>) => {
    await wrappedAct(() => root.render(createElement(DaemonContext.Provider, {
      value: { client, config: { baseUrl: opts.terminalBaseUrl ?? '', token: '', provider: '' }, setConfig: () => {}, sessionId: opts.sessionId ?? '', setSessionId: () => {} } as never,
    }, TitleProvider ? createElement(TitleProvider, null, createElement(component, next)) : createElement(component, next))));
    await settle();
  };
  await update(props);
  return {
    doc: dom.window.document, window: dom.window, requests, act: wrappedAct, update, settle,
    close: async () => {
      await wrappedAct(() => root.unmount());
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, IS_REACT_ACT_ENVIRONMENT: false });
      if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else delete (globalThis as { navigator?: unknown }).navigator;
      if (oldHtmlElement) Object.defineProperty(globalThis, 'HTMLElement', oldHtmlElement); else Reflect.deleteProperty(globalThis, 'HTMLElement');
      if (opts.terminalClient) {
        if (oldRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', oldRaf); else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
        if (oldCancelRaf) Object.defineProperty(globalThis, 'cancelAnimationFrame', oldCancelRaf); else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
        globalThis.fetch = oldFetch;
      }
      dom.window.close();
    },
  };
}

export const textOf = (doc: Document, selector: string): string => doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** The control a person presses for `text` in Simple view: the mode is chosen in the left rail, a terminal is split from its own header, and with no terminal yet «+» opens the first one. */
export function desktopButton(doc: Document, text: string): { click(): void } | undefined {
  const win = doc.defaultView as unknown as { CustomEvent: typeof CustomEvent; dispatchEvent(event: Event): boolean };
  const named = [...doc.querySelectorAll('button')].find((b) => b.textContent === text);
  if (named) return named;
  if (text === 'Terminal' || text === 'Chat') return { click: () => { win.dispatchEvent(new win.CustomEvent('elanous:select-desktop-mode', { detail: text.toLowerCase() })); } };
  const label = text === 'Split' ? 'Split right' : text;
  return doc.querySelector<HTMLButtonElement>(`[data-cell-focused] button[aria-label="${label}"]`) ?? doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    ?? (label.startsWith('Split ') ? doc.querySelector<HTMLButtonElement>('[data-el="desktop.view.new"]') : null) ?? undefined;
}
