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
    /** What the page sends over the chat connection (absent = the page has no connectAcp). */
    readonly acpSend?: (method: string, params: unknown) => unknown } = {},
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
  if (opts.userAgent) Object.defineProperty(dom.window.navigator, 'userAgent', { value: opts.userAgent, configurable: true });
  dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  // the page reads `navigator` (desktop window or browser tab): the runtime's own navigator must not answer for the page
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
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
    ...(opts.acpSend ? { connectAcp: () => ({ send: async (method: string, params: unknown) => opts.acpSend!(method, params) }) } : {}),
    fetchResponse: async (path: string, init?: RequestInit) => Response.json(await fetchJson(path, init)),
  };
  const root = createRoot(dom.window.document.getElementById('root')!);
  const wrappedAct = async (fn: () => Promise<void> | void) => { await act(async () => { await fn(); }); };
  const settle = async () => { for (let i = 0; i < 3; i++) await wrappedAct(() => new Promise((r) => setTimeout(r, 0))); };
  const update = async (next: Record<string, unknown>) => {
    await wrappedAct(() => root.render(createElement(DaemonContext.Provider, {
      value: { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: opts.sessionId ?? '', setSessionId: () => {} } as never,
    }, createElement(component, next))));
    await settle();
  };
  await update(props);
  return {
    doc: dom.window.document, window: dom.window, requests, act: wrappedAct, update, settle,
    close: async () => {
      await wrappedAct(() => root.unmount());
      Object.assign(globalThis, { window: oldWindow, document: oldDocument, IS_REACT_ACT_ENVIRONMENT: false });
      if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else delete (globalThis as { navigator?: unknown }).navigator;
      dom.window.close();
    },
  };
}

export const textOf = (doc: Document, selector: string): string => doc.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
