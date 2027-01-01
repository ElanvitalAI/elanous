// A synthetic phone browser: React and the shipped viewers run as-is; only browser devices are played.
import { createRequire } from 'node:module';
import type { Screen } from './docs-screen.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactApi = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type DomApi = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };

export async function phoneScreen(): Promise<Screen> {
  const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
  const React = requirePwa('react') as ReactApi;
  const { createRoot } = requirePwa('react-dom/client') as DomApi;
  const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/link/', pretendToBeVisual: true });
  Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
  const paper: object = new Proxy(() => undefined, { get: (_target, name) => name === Symbol.toPrimitive ? () => 0 : name === 'measureText' ? (text: string) => ({ width: text.length * 10 }) : name === 'canvas' ? { width: 375, height: 700 } : paper, apply: () => paper, set: () => true });
  Object.assign(window.HTMLCanvasElement.prototype, { getContext: () => paper, setPointerCapture() {}, releasePointerCapture() {} });
  Object.defineProperty(window.document, 'fonts', { value: { add() {}, has: () => true, load: async () => [], addEventListener() {}, removeEventListener() {} }, configurable: true });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 375, bottom: 700, width: 375, height: 700, toJSON() {} });
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 375 });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 700 });
  const quiet = class { observe() {} unobserve() {} disconnect() {} };
  const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, Path2D: class {}, ResizeObserver: quiet, IntersectionObserver: quiet,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }), FontFace: class { load() { return Promise.resolve(this); } } };
  for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLDivElement', 'HTMLIFrameElement', 'HTMLImageElement', 'HTMLAnchorElement', 'HTMLButtonElement', 'SVGElement', 'Element', 'Node', 'NodeFilter', 'DocumentFragment', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer', 'devicePixelRatio', 'Image', 'HTMLCanvasElement', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'history']) played[name] = (window as unknown as Record<string, unknown>)[name];
  Object.assign(window, { ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: played.matchMedia, Path2D: played.Path2D, FontFace: played.FontFace });
  const globals = globalThis as unknown as Record<string, unknown>;
  const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
  for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
  const host = window.document.getElementById('root')!;
  const root = createRoot(host);
  const turn = () => React.act(() => new Promise<void>((done) => { setTimeout(done, 20); })); // wait-reason: viewers load files asynchronously
  const send = (el: Element, handler: string, event: object) => React.act(async () => {
    const holder = el as unknown as Record<string, Record<string, (event: unknown) => void>>;
    holder[Object.keys(el).find((key) => key.startsWith('__reactProps'))!]![handler]!(event);
  });
  return {
    show: (type, props) => React.act(async () => { root.render(React.createElement(type, props)); }),
    all: (selector) => [...host.querySelectorAll(selector)], text: () => host.textContent ?? '',
    press: (el) => send(el, 'onClick', { preventDefault() {}, stopPropagation() {} }), send,
    until: async (ready) => { for (let i = 0; i < 400; i += 1) { if (ready()) return true; await turn(); } return ready(); },
    close: async () => { await React.act(async () => { root.unmount(); }); for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); } window.close(); },
  };
}
