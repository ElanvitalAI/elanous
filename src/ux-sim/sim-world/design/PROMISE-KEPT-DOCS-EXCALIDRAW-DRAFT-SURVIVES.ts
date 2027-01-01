// The app goes away in the middle of drawing and the strokes come back: the shipped page component with the real drawing package over the real route and a
// real folder. Played: the wire (it fails while the app dies), the storage of the browser (it outlives the page), the canvas (this world has none).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Loaded by address: the root type check does not know the packages of the page.
const page = (path: string): string => new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).href;
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type PwaReact = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type PwaDomClient = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };
interface Thing { readonly type: string }

/** As much of the browser's storage as a page uses. What is put in stays when the page goes. */
function storage(): unknown {
  const kept = new Map<string, unknown>();
  const later = (run: () => void): void => { setTimeout(run, 0); };
  const asked = (result: unknown): Record<string, unknown> => ({ result });
  const base = {
    createObjectStore() { return {}; },
    transaction() {
      const work: Record<string, unknown> = {};
      work.objectStore = () => ({
        put: (row: { key: string }) => { kept.set(row.key, structuredClone(row)); return asked(row.key); },
        delete: (key: string) => { kept.delete(key); return asked(undefined); },
        getAll: () => asked([...kept.values()].map((row) => structuredClone(row))),
      });
      later(() => { (work.oncomplete as (() => void) | undefined)?.(); });
      return work;
    },
  };
  return { open() { const one = asked(base); later(() => { (one.onupgradeneeded as (() => void) | undefined)?.(); (one.onsuccess as (() => void) | undefined)?.(); }); return one; }, kept, close() { (base as { onclose?: () => void }).onclose?.(); } };
}
const EMPTY = `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'theirs', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} }, null, 2)}\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-DOCS-EXCALIDRAW-DRAFT-SURVIVES',
  title: 'Strokes that were not saved when the app went away are offered again, and never written over a newer file',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.drawing-draft', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), docs = join(folder, 'docs'), file = join(docs, '그림.excalidraw');
    mkdirSync(docs, { recursive: true });
    writeFileSync(file, EMPTY);
    let dying = false;
    const client = { fetchResponse: async (path: string, init?: RequestInit) => {
      if (dying && init?.method === 'PUT') throw new Error('the app is going away');
      return handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null });
    } };
    const strokes = (path = file): number => (JSON.parse(readFileSync(path, 'utf8')) as { elements: readonly Thing[] }).elements.filter((one) => one.type === 'freedraw').length;

    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as PwaReact, { createRoot } = requirePwa('react-dom/client') as PwaDomClient;
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/', pretendToBeVisual: true });
    const paper: object = new Proxy(() => undefined, { get: (_t, name) => (name === Symbol.toPrimitive ? () => 0 : name === 'measureText' ? (text: string) => ({ width: text.length * 10 }) : name === 'canvas' ? { width: 1000, height: 700 } : paper), apply: () => paper, set: () => true });
    Object.assign(window.HTMLCanvasElement.prototype, { getContext: () => paper, setPointerCapture() {}, releasePointerCapture() {} });
    Object.defineProperty(window.document, 'fonts', { value: { add() {}, has: () => true, load: async () => [], addEventListener() {}, removeEventListener() {} }, configurable: true });
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, toJSON() {} });
    const globals = globalThis as unknown as Record<string, unknown>, quiet = class { observe() {} unobserve() {} disconnect() {} };
    const phoneStorage = storage() as { kept: Map<string, { text: string }>; close(): void };
    const played: Record<string, unknown> = {
      window, IS_REACT_ACT_ENVIRONMENT: true, indexedDB: phoneStorage, Path2D: class {}, ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
      FontFace: class { load() { return Promise.resolve(this); } },
    };
    for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLDivElement', 'HTMLIFrameElement', 'HTMLImageElement', 'HTMLAnchorElement', 'HTMLButtonElement', 'SVGElement', 'Element', 'Node', 'NodeFilter', 'DocumentFragment', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer', 'devicePixelRatio', 'Image', 'HTMLCanvasElement', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'history'])
      played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: played.matchMedia, Path2D: played.Path2D, FontFace: played.FontFace });
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!, opened: string[] = [];
    let root = createRoot(host);
    const wait = async (what: string, so: () => boolean): Promise<void> => { for (let i = 0; i < 300 && !so(); i += 1) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); }); if (!so()) throw new Error(`waited in vain: ${what}; the page says ${host.textContent?.slice(0, 200)}`); }; // wait-reason: the drawing opens and saves by itself
    const rest = (ms: number): Promise<void> => React.act(async () => { await new Promise((done) => setTimeout(done, ms)); }); // wait-reason: the page keeps a drawing a moment after a stroke
    const el = (name: string) => host.querySelector(`[data-el="design.docs.draft${name}"]`);
    // The looks of the package are no part of this world.
    Bun.plugin({ name: 'no-looks', setup(build) { build.module('@excalidraw/excalidraw/index.css', () => ({ exports: {}, loader: 'object' })); } });
    try {
      const { default: ExcalidrawDoc } = await import(page('components/design/docs/ExcalidrawDoc.tsx')) as { default: unknown };
      const open = async (): Promise<void> => {
        root = createRoot(host);
        await React.act(async () => { root.render(React.createElement(ExcalidrawDoc, { client, path: 'docs/그림.excalidraw', onDirty() {}, onOpen: (path: string) => { opened.push(path); } })); });
        await wait('the drawing opens', () => host.querySelector('canvas.interactive') !== null);
        await rest(100);
      };
      const stroke = async (at: number): Promise<void> => {
        const canvas = host.querySelector('canvas.interactive')!;
        const pointer = (on: EventTarget, type: string, x: number, y: number, buttons: number): void => {
          const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons });
          Object.assign(event, { pointerId: 1, pointerType: 'mouse', pressure: 0.5 }); on.dispatchEvent(event);
        };
        await React.act(async () => { host.querySelector<HTMLElement>('[data-testid="toolbar-freedraw"]')!.click(); });
        await React.act(async () => { pointer(canvas, 'pointerdown', 300, at, 1); });
        for (const x of [320, 350, 390]) await React.act(async () => { pointer(window as unknown as EventTarget, 'pointermove', x, at + 10, 1); });
        await React.act(async () => { pointer(window as unknown as EventTarget, 'pointerup', 390, at + 10, 0); });
      };
      /** The app dies: nothing more is written, the page is gone, the storage stays. */
      const crash = async (): Promise<void> => { dying = true; await rest(600); await React.act(async () => { root.unmount(); }); await rest(50); dying = false; };

      await open(); dying = true;
      for (const at of [200, 300, 400]) await stroke(at);
      await crash();
      check('the file has none of the three strokes', strokes(), 0);
      const storedStrokes = [...phoneStorage.kept.values()].map((draft) => (JSON.parse(draft.text) as { elements: Thing[] }).elements.filter((one) => one.type === 'freedraw').length);
      check('the phone kept all three unsaved strokes', storedStrokes, [3]);
      if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
      await open();
      check('the drawing is offered', [el('') !== null, el('.go-on')?.textContent], [true, 'Go on with it']);
      check('nothing is written before the person says so', strokes(), 0);
      await React.act(async () => { (el('.go-on') as HTMLElement).click(); });
      await wait('the strokes are in the file', () => strokes() === 3);
      await wait('the offer is gone', () => el('') === null);
      check('all three strokes are in the file', strokes(), 3);

      dying = true; await stroke(500); await crash();
      writeFileSync(file, EMPTY); // another program wrote the file meanwhile
      await open();
      check('over a newer file both are kept', el('.go-on')?.textContent, 'Save it as its own file');
      await React.act(async () => { (el('.go-on') as HTMLElement).click(); });
      await wait('the other file is made', () => opened.length === 1);
      check('the newer file is as it was, the strokes stand in a file of their own', [readFileSync(file, 'utf8') === EMPTY, opened, strokes(join(folder, opened[0]!))], [true, ['docs/그림-2.excalidraw'], 4]);
      await React.act(async () => { root.unmount(); });

      await open(); await stroke(250);
      await wait('a stroke is saved by itself', () => strokes() === 1);
      await rest(200); await React.act(async () => { root.unmount(); });
      await open();
      check('after saving nothing is offered', el(''), null);
      check('after saving the phone has no draft', phoneStorage.kept.size, 0);
      check('no other file came', readdirSync(docs).length, 2);
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      phoneStorage.close();
      window.close();
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
