// The screen of the DOCS scenes: a page of its own (no real browser) in which the shipped components are mounted. Only what a browser gives is
// played here: the window, the address, the storage, the size of the screen and a canvas that takes every stroke.
import { createRequire } from 'node:module';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
// The root type check has no React types: only what these scenes call.
type PwaReact = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type PwaDomClient = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };

/** A page part, loaded as it runs. The root type check does not follow it: the page has its own check and its own packages. */
export const pagePart = async (path: string): Promise<Record<string, unknown>> => await import(new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).pathname) as Record<string, unknown>;

export interface Screen {
  readonly show: (type: unknown, props: object) => Promise<void>;
  readonly all: (selector: string) => Element[];
  readonly text: () => string;
  readonly press: (el: Element) => Promise<void>;
  /** A finger or the mouse: the handler React put on `el` is called with `event`. */
  readonly send: (el: Element, handler: string, event: object) => Promise<void>;
  readonly until: (ready: () => boolean) => Promise<boolean>;
  readonly close: () => Promise<void>;
}

const NAMES = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const TURNS = 400; // not-policy: turns of 10 ms a screen is given to show what was asked of it
const WIDE = 800; // not-policy: the width of the made-up screen

export async function screen(address = 'http://here.test/app/design/docs/'): Promise<Screen> {
  const React = requirePwa('react') as PwaReact;
  const { parseHTML } = requirePwa('linkedom') as { parseHTML(html: string): { window: Record<string, any> } };
  const { createRoot } = requirePwa('react-dom/client') as PwaDomClient;
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)] as const);
  const set = (name: string, value: unknown): void => { Object.defineProperty(globals, name, { value, configurable: true, writable: true }); };
  const { window } = parseHTML('<!doctype html><html><head></head><body><div id="root"></div></body></html>');
  let here = address;
  const store = new Map<string, string>();
  Object.defineProperty(window, 'location', { configurable: true, value: { get href() { return here; }, get search() { return new URL(here).search; } } });
  Object.defineProperty(window, 'history', { configurable: true, value: { state: null, replaceState: (_: unknown, __: string, to: URL | string) => { here = String(to); } } });
  window.requestAnimationFrame = (draw: (time: number) => void) => setTimeout(() => draw(Date.now()), 0); // wait-reason: the next picture of a screen
  window.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  // Every stroke is taken and nothing is painted. `canvas` is the element the strokes would have gone to.
  const context = function (this: unknown): unknown {
    return new Proxy({ canvas: this }, { get: (target, key) => key === 'canvas' ? target.canvas
      : key === 'measureText' ? () => ({ width: 0, actualBoundingBoxAscent: 0, actualBoundingBoxDescent: 0 })
      : key === 'getTransform' ? () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) : key === 'getLineDash' ? () => [] : () => undefined, set: () => true });
  };
  for (const kind of [window.HTMLCanvasElement, window.HTMLElement]) Object.defineProperty(kind.prototype, 'getContext', { configurable: true, writable: true, value: context });
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => WIDE });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => WIDE });
  for (const [name, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
    IS_REACT_ACT_ENVIRONMENT: true })) set(name, value);
  const host = window.document.getElementById('root') as unknown as HTMLElement;
  const root = createRoot(host);
  const turn = (): Promise<void> => React.act(() => new Promise<void>((done) => { setTimeout(done, 10); })); // wait-reason: the screen draws what a finished read brought
  const props = (el: Element): Record<string, (event: unknown) => void> => {
    const holder = el as unknown as Record<string, Record<string, (event: unknown) => void>>;
    return holder[Object.keys(el).find((key) => key.startsWith('__reactProps'))!]!;
  };
  const send = (el: Element, handler: string, event: object) => React.act(async () => { props(el)[handler]!(event); });
  return {
    show: (type, given) => React.act(async () => { root.render(React.createElement(type, given)); }),
    all: (selector) => [...host.querySelectorAll(selector)],
    text: () => host.textContent ?? '',
    press: (el) => send(el, 'onClick', { preventDefault: () => undefined, stopPropagation: () => undefined }),
    send,
    until: async (ready) => { for (let i = 0; i < TURNS; i += 1) { if (ready()) return true; await turn(); } return ready(); },
    close: async () => {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of saved) { if (was) Object.defineProperty(globals, name, was); else delete globals[name]; }
    },
  };
}
