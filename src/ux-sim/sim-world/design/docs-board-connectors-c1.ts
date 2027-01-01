// The real board page and drawing package, with a simulated browser canvas and local project.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createSticky } from '../../../../apps/pwa/src/lib/design/board-sticky.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const page = (path: string): string => new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).href;
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
type ReactApi = { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
type RootApi = { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };

function storage(): unknown {
  const kept = new Map<string, unknown>();
  const later = (run: () => void): void => { setTimeout(run, 0); }; // wait-reason: IndexedDB events are asynchronous
  const asked = (result: unknown): Record<string, unknown> => ({ result });
  const base = { createObjectStore() { return {}; }, transaction() {
    const work: Record<string, unknown> = {};
    work.objectStore = () => ({ put: (row: { key: string }) => { kept.set(row.key, structuredClone(row)); return asked(row.key); }, delete: (key: string) => { kept.delete(key); return asked(undefined); }, getAll: () => asked([...kept.values()].map(row => structuredClone(row))) });
    later(() => { (work.oncomplete as (() => void) | undefined)?.(); }); return work;
  } };
  return { open() { const one = asked(base); later(() => { (one.onupgradeneeded as (() => void) | undefined)?.(); (one.onsuccess as (() => void) | undefined)?.(); }); return one; } };
}

export const connectorScenario: SimWorldScenario = {
  id: 'DOCS-BOARD-CONNECTORS-C1', title: 'Board connector handles join notes',
  async run(ctx) {
    const failures: string[] = [];
    const passed = new Set<string>();
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.board.connector', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      else passed.add(name);
    };
    const folder = join(ctx.universeRoot, 'project'), docs = join(folder, 'docs'), file = join(docs, 'ideas.board.excalidraw');
    mkdirSync(docs, { recursive: true });
    const one = createSticky([], 'First', 'Tester', { x: 100, y: 100 });
    const two = createSticky(one.elements, 'Second', 'Tester', { x: 500, y: 100 });
    const otherBox = { ...one.elements.find(e => e.id === one.id)!, id: 'unrelated-box', x: 750, y: 250, customData: {}, boundElements: [] };
    writeFileSync(file, JSON.stringify({ type: 'excalidraw', version: 2, elements: [...two.elements, otherBox], appState: {}, files: {} }));
    const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null }) };
    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const React = requirePwa('react') as ReactApi, { createRoot } = requirePwa('react-dom/client') as RootApi;
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/app/design/docs/', pretendToBeVisual: true });
    const paper: object = new Proxy(() => undefined, { get: (_t, name) => (name === Symbol.toPrimitive ? () => 0 : name === 'measureText' ? (text: string) => ({ width: text.length * 10 }) : name === 'canvas' ? { width: 1000, height: 700 } : paper), apply: () => paper, set: () => true });
    Object.assign(window.HTMLCanvasElement.prototype, { getContext: () => paper, setPointerCapture() {}, releasePointerCapture() {} });
    Object.assign(window.HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {} });
    Object.defineProperty(window.document, 'fonts', { value: { add() {}, has: () => true, load: async () => [], addEventListener() {}, removeEventListener() {} }, configurable: true });
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, toJSON() {} });
    const globals = globalThis as unknown as Record<string, unknown>, quiet = class { observe() {} unobserve() {} disconnect() {} };
    const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, indexedDB: storage(), Path2D: class {}, ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }), FontFace: class { load() { return Promise.resolve(this); } } };
    for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLDivElement', 'HTMLIFrameElement', 'HTMLImageElement', 'HTMLAnchorElement', 'HTMLButtonElement', 'SVGElement', 'Element', 'Node', 'NodeFilter', 'DocumentFragment', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer', 'devicePixelRatio', 'Image', 'HTMLCanvasElement', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'history']) played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: played.matchMedia, Path2D: played.Path2D, FontFace: played.FontFace });
    const before = new Map(Object.keys(played).map(name => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    const host = window.document.getElementById('root')!, root = createRoot(host);
    // source: src/ux-sim/sim-world/design/DOCS-EXCALIDRAW-DRAFT-SURVIVES.ts
    const wait = async (what: string, so: () => boolean): Promise<void> => { for (let i = 0; i < 300 && !so(); i += 1) await React.act(async () => { await new Promise(done => setTimeout(done, 20)); }); if (!so()) throw new Error(`waited in vain: ${what}; ${host.textContent?.slice(0, 200)}`); }; // wait-reason: the drawing opens and saves asynchronously
    const current = () => (JSON.parse(readFileSync(file, 'utf8')) as { elements: readonly Record<string, any>[] }).elements;
    Bun.plugin({ name: 'no-looks', setup(build) { build.module('@excalidraw/excalidraw/index.css', () => ({ exports: {}, loader: 'object' })); } });
    try {
      const { DocTabs } = await import(page('components/design/docs/DocTabs.tsx')) as { DocTabs: unknown };
      await React.act(async () => { root.render(React.createElement(DocTabs, { client, initialPath: 'docs/ideas.board.excalidraw' })); });
      await wait('board opens', () => host.querySelector('canvas.interactive') !== null);
      const canvas = host.querySelector('canvas.interactive')!;
      const pointer = (on: EventTarget, type: string, x: number, y: number, buttons: number): void => { const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons }); Object.assign(e, { pointerId: 1, pointerType: 'mouse', pressure: 0.5 }); on.dispatchEvent(e); };
      const found: { x: number; y: number }[] = [];
      // source: src/ux-sim/sim-world/design/DOCS-EXCALIDRAW-DRAFT-SURVIVES.ts (simulated canvas size)
      for (let y = 50; y < 650 && found.length < 2; y += 25) for (let x = 50; x < 950 && found.length < 2; x += 25) {
        await React.act(async () => { pointer(canvas, 'pointermove', x, y, 0); });
        const handle = host.querySelector<HTMLElement>('[data-el="design.docs.board.connector-handle"]');
        if (handle && !found.some(p => Math.abs(p.x - x) < 200 && Math.abs(p.y - y) < 150)) found.push({ x, y });
      }
      check('two notes show handles', found.length, 2);
      if (found.length === 2) {
        const [a, b] = found;
        await React.act(async () => { pointer(canvas, 'pointermove', a!.x, a!.y, 0); });
        const handle = host.querySelector<HTMLElement>('[data-el="design.docs.board.connector-handle"]')!;
        check('existing board shows four connector handles', host.querySelectorAll('[data-el="design.docs.board.connector-handle"]').length, 4);
        const beforeSelfDrop = current();
        await React.act(async () => { pointer(handle, 'pointerdown', a!.x, a!.y, 1); pointer(handle, 'pointerup', a!.x, a!.y, 0); });
        check('existing self-drop leaves board unchanged', current(), beforeSelfDrop);
        await React.act(async () => { pointer(canvas, 'pointermove', a!.x, a!.y, 0); });
        const joinHandle = host.querySelector<HTMLElement>('[data-el="design.docs.board.connector-handle"]')!;
        await React.act(async () => { pointer(joinHandle, 'pointerdown', a!.x, a!.y, 1); pointer(joinHandle, 'pointerup', b!.x, b!.y, 0); });
        await wait('arrow saved', () => current().some(e => e.type === 'arrow'));
        const arrows = current().filter(e => e.type === 'arrow');
        check('one arrow is bound at both notes', arrows.map(e => [e.startBinding?.elementId, e.endBinding?.elementId]), [[one.id, two.id]]);
        await React.act(async () => { pointer(canvas, 'pointermove', a!.x, a!.y, 0); });
        const secondHandle = host.querySelector<HTMLElement>('[data-el="design.docs.board.connector-handle"]')!;
        await React.act(async () => { pointer(secondHandle, 'pointerdown', a!.x, a!.y, 1); pointer(secondHandle, 'pointerup', 850, 600, 0); });
        await wait('new note and arrow saved', () => current().filter(e => e.type === 'arrow').length === 2);
        const afterDrop = current(), notes = afterDrop.filter(e => e.customData?.elanous?.kind === 'sticky');
        const newNote = notes.find(e => e.id !== one.id && e.id !== two.id);
        check('empty drop makes one connected note', [notes.length, afterDrop.filter(e => e.type === 'arrow' && e.startBinding?.elementId === one.id && e.endBinding?.elementId === newNote?.id).length], [3, 1]);
        await React.act(async () => { pointer(canvas, 'pointermove', b!.x, b!.y, 0); });
        const reverseHandle = host.querySelector<HTMLElement>('[data-el="design.docs.board.connector-handle"]')!;
        await React.act(async () => { pointer(reverseHandle, 'pointerdown', b!.x, b!.y, 1); pointer(reverseHandle, 'pointerup', a!.x, a!.y, 0); });
        await wait('reverse arrow saved', () => current().filter(e => e.type === 'arrow').length === 3);
        check('second connector is bound to both existing notes', current().filter(e => e.type === 'arrow' && e.startBinding?.elementId === two.id && e.endBinding?.elementId === one.id).length, 1);
        const endpoint = (arrow: Record<string, any>, which: 'start' | 'end'): number[] => {
          const point = which === 'start' ? arrow.points[0] : arrow.points[arrow.points.length - 1];
          return [arrow.x + point[0], arrow.y + point[1]];
        };
        const onNote = (arrow: Record<string, any>, which: 'start' | 'end', note: Record<string, any>): boolean => {
          const [x, y] = endpoint(arrow, which);
          // source: apps/pwa/src/lib/design/board-connect.ts (bound arrows have a binding gap)
          const margin = Math.abs(arrow[`${which}Binding`]?.gap ?? 0) + 1;
          return x! >= note.x - margin && x! <= note.x + note.width + margin && y! >= note.y - margin && y! <= note.y + note.height + margin
            && Math.min(Math.abs(x! - note.x), Math.abs(x! - (note.x + note.width)), Math.abs(y! - note.y), Math.abs(y! - (note.y + note.height))) <= margin;
        };
        const initialArrow = current().find(e => e.type === 'arrow' && e.endBinding?.elementId === two.id)!;
        const firstBefore = current().find(e => e.id === one.id)!;
        await React.act(async () => { pointer(canvas, 'pointerdown', a!.x + 20, a!.y + 20, 1); });
        for (const delta of [10, 30, 60]) await React.act(async () => { pointer(canvas, 'pointermove', a!.x + 20 + delta, a!.y + 20 + delta, 1); });
        await React.act(async () => { pointer(window as unknown as EventTarget, 'pointerup', a!.x + 80, a!.y + 80, 0); });
        await wait('first note moved', () => current().some(e => e.id === one.id && e.x !== firstBefore.x));
        const firstArrow = current().find(e => e.id === initialArrow.id)!;
        check('arrow follows source note', [firstArrow.startBinding?.elementId, firstArrow.endBinding?.elementId, JSON.stringify(endpoint(firstArrow, 'start')) !== JSON.stringify(endpoint(initialArrow, 'start'))], [one.id, two.id, true]);
        check('both endpoints touch notes after source moves', [onNote(firstArrow, 'start', current().find(e => e.id === one.id)!), onNote(firstArrow, 'end', current().find(e => e.id === two.id)!)], [true, true]);
        const previousNote = current().find(e => e.id === two.id)!;
        await React.act(async () => { pointer(canvas, 'pointerdown', b!.x + 20, b!.y + 20, 1); });
        for (const delta of [10, 30, 60]) await React.act(async () => { pointer(canvas, 'pointermove', b!.x + 20 + delta, b!.y + 20 + delta, 1); });
        await React.act(async () => { pointer(window as unknown as EventTarget, 'pointerup', b!.x + 80, b!.y + 80, 0); });
        await wait('second note moved', () => current().some(e => e.id === two.id && e.x !== previousNote.x));
        const secondArrow = current().find(e => e.id === initialArrow.id)!;
        check('arrow follows target note', [secondArrow.startBinding?.elementId, secondArrow.endBinding?.elementId, JSON.stringify(endpoint(secondArrow, 'end')) !== JSON.stringify(endpoint(firstArrow, 'end'))], [one.id, two.id, true]);
        check('both endpoints touch notes after target moves', [onNote(secondArrow, 'start', current().find(e => e.id === one.id)!), onNote(secondArrow, 'end', current().find(e => e.id === two.id)!)], [true, true]);
        const beforeDelete = current();
        const removedArrows = new Set(beforeDelete.filter(e => e.type === 'arrow' && (e.startBinding?.elementId === two.id || e.endBinding?.elementId === two.id)).map(e => e.id));
        check('two arrows are attached to the note being deleted', removedArrows.size, 2);
        await React.act(async () => { pointer(canvas, 'pointerdown', b!.x + 80, b!.y + 80, 1); pointer(window as unknown as EventTarget, 'pointerup', b!.x + 80, b!.y + 80, 0); });
        await React.act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!.click(); });
        await wait('second note deleted', () => !current().some(e => e.id === two.id));
        const afterDelete = current();
        check('deleting one note removes only its arrow', [afterDelete.filter(e => e.customData?.elanous?.kind === 'sticky').length, afterDelete.filter(e => e.type === 'arrow').map(e => [e.startBinding?.elementId, e.endBinding?.elementId])], [2, [[one.id, newNote?.id]]]);
        check('deleted arrow is not bound to surviving note', (afterDelete.find(e => e.id === one.id)?.boundElements ?? []).some((item: { id: string }) => item.id === initialArrow.id), false);
        const surviving = (elements: readonly Record<string, any>[]) => elements
          .filter(e => e.id !== two.id && e.containerId !== two.id && !removedArrows.has(e.id))
          .map(({ version: _version, versionNonce: _nonce, updated: _updated, ...element }) => ({
            ...element, ...(Array.isArray(element.boundElements) ? { boundElements: element.boundElements.filter((item: { id: string }) => !removedArrows.has(item.id)) } : {}),
          }));
        check('every surviving element is unchanged by deletion', surviving(afterDelete), surviving(beforeDelete));
        check('unrelated rectangle survives deletion', afterDelete.filter(e => e.id === 'unrelated-box').length, 1);
      }
      check('all connector conditions through document tabs', ['existing board shows four connector handles', 'existing self-drop leaves board unchanged', 'one arrow is bound at both notes', 'arrow follows source note', 'both endpoints touch notes after source moves', 'arrow follows target note', 'both endpoints touch notes after target moves', 'empty drop makes one connected note', 'second connector is bound to both existing notes', 'two arrows are attached to the note being deleted', 'deleting one note removes only its arrow', 'deleted arrow is not bound to surviving note', 'every surviving element is unchanged by deletion', 'unrelated rectangle survives deletion'].map(name => passed.has(name)), [true, true, true, true, true, true, true, true, true, true, true, true, true, true]);
      await React.act(async () => { root.unmount(); });
    } finally {
      for (const [name, descriptor] of before) { if (descriptor) Object.defineProperty(globals, name, descriptor); else delete globals[name]; }
      window.close();
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [connectorScenario];
