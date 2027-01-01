// The package converter is real; a DOM and font measurement stand in for the browser.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UML-LIBRARY-SHAPES',
  title: 'UML library contains stretchable class and six arrow presets',
  async run(ctx) {
    const { JSDOM } = requirePwa('jsdom') as typeof import('jsdom');
    const { window } = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://pc/', pretendToBeVisual: true });
    const Font = class { load() { return Promise.resolve(this); } };
    const paper: object = new Proxy(() => undefined, { get: (_t, name) => name === Symbol.toPrimitive ? () => 0 : name === 'measureText' ? (text: string) => ({ width: text.length * 10 }) : name === 'canvas' ? { width: 1000, height: 700 } : paper, apply: () => paper, set: () => true });
    Object.assign(window.HTMLCanvasElement.prototype, { getContext: () => paper, setPointerCapture() {}, releasePointerCapture() {} });
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, toJSON() {} });
    Object.defineProperty(window, 'FontFace', { value: Font, configurable: true, writable: true });
    Object.defineProperty(window.document, 'fonts', { value: { add() {}, has: () => true, load: async () => [], addEventListener() {}, removeEventListener() {} }, configurable: true });
    const globals = globalThis as unknown as Record<string, unknown>, quiet = class { observe() {} unobserve() {} disconnect() {} };
    const played: Record<string, unknown> = { window, IS_REACT_ACT_ENVIRONMENT: true, Path2D: class {}, FontFace: Font, ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) };
    for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLDivElement', 'HTMLIFrameElement', 'HTMLImageElement', 'HTMLAnchorElement', 'HTMLButtonElement', 'SVGElement', 'Element', 'Node', 'NodeFilter', 'DocumentFragment', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'getSelection', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer', 'devicePixelRatio', 'Image', 'HTMLCanvasElement', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'history']) played[name] = (window as unknown as Record<string, unknown>)[name];
    Object.assign(window, { ResizeObserver: quiet, IntersectionObserver: quiet, matchMedia: played.matchMedia, Path2D: played.Path2D });
    const before = new Map(Object.keys(played).map((name) => [name, Object.getOwnPropertyDescriptor(globals, name)]));
    for (const [name, value] of Object.entries(played)) Object.defineProperty(globals, name, { value, configurable: true, writable: true });
    try {
      const page = (path: string) => new URL(`../../../../apps/pwa/src/${path}`, import.meta.url).href;
      const { library } = await import(page('lib/design/excalidraw-package.ts'));
      const lib = await library();
      lib.setCustomTextMetricsProvider({ getLineWidth: (text: string) => text.length * 10 });
      const React = requirePwa('react') as { act(run: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
      const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: unknown): { render(node: unknown): void; unmount(): void } };
      const custom = { id: 'my-shape', name: 'Mine', status: 'published', created: 1, elements: lib.convertToExcalidrawElements([{ type: 'ellipse', x: 0, y: 0, width: 20, height: 20 }]) };
      window.localStorage.setItem('elanous.pwa.excalidrawShapes', JSON.stringify([custom]));
      Bun.plugin({ name: 'uml-no-css', setup(build) { build.module('@excalidraw/excalidraw/index.css', () => ({ exports: {}, loader: 'object' })); } });
      const { default: Doc } = await import(page('components/design/docs/ExcalidrawDoc.tsx'));
      const host = window.document.getElementById('root')!;
      const root = createRoot(host);
      let written = '';
      const drawingFile = join(ctx.universeRoot, `uml-drawing-${ctx.engine}-${ctx.seed}.json`);
      const client = { lookOnly: false, fetchResponse: async (_path: string, init?: RequestInit) => {
        if (init?.method === 'PUT') { writeFileSync(drawingFile, JSON.parse(String(init.body)).text); written = readFileSync(drawingFile, 'utf8'); return Response.json({ ok: true, version: 'v2' }); }
        return Response.json({ ok: true, version: 'v1', text: JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: {}, files: {} }) });
      } };
      let items: Array<{ name: string; elements: Array<{ id: string; type: string; text: string; groupIds: string[]; x: number; y: number; width: number; height: number; roundness: { type: number } | null; strokeStyle: string; startArrowhead: string | null; endArrowhead: string | null }> }>;
      try {
        await React.act(async () => { root.render(React.createElement(Doc, { client, path: 'docs/a.excalidraw', onDirty() {}, onOpen() {} })); });
        for (let i = 0; i < 300 && (!host.querySelector('canvas.interactive') || JSON.parse(window.localStorage.getItem('elanous.pwa.excalidrawShapes') ?? '[]').length !== 11); i++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); });
        const saved = JSON.parse(window.localStorage.getItem('elanous.pwa.excalidrawShapes') ?? '[]');
        if (!host.querySelector('canvas.interactive') || saved.length !== 11 || saved[0].id !== 'my-shape') return simWorldFailure(`editor did not load UML alongside saved items: ${JSON.stringify(saved.map((item: { id: string }) => item.id))}; ${host.textContent?.slice(0, 200)}`);
        items = saved.slice(1);
        await React.act(async () => { (host.querySelector('[aria-label="Library"]') as HTMLElement).click(); });
        const item = host.querySelectorAll('.library-unit__dragger')[1] as HTMLElement;
        await React.act(async () => { item.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); item.click(); });
        // Wait for the editor's debounced save; source: 내부 문서 `SIMKIT`
        for (let i = 0; i < 300 && !written; i++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); });
        if (!written) return simWorldFailure('Clicking Class did not save a drawing');
        const inserted = JSON.parse(written).elements as Array<{ type: string; groupIds: string[] }>;
        const insertedClass = JSON.stringify(inserted.map((element) => element.type)) === JSON.stringify(['rectangle', 'line', 'line', 'text', 'text', 'text']) && inserted.every((element) => element.groupIds.length === 1 && element.groupIds[0] === inserted[0].groupIds[0]);
        ctx.recorder.event('uml-class-click', { insertedClass });
        if (!insertedClass) return simWorldFailure('Clicking Class did not insert a grouped class');
        const canvas = host.querySelector('canvas.interactive')!;
        const pointer = (on: EventTarget, type: string, x: number, y: number, buttons: number) => {
          const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons });
          Object.assign(event, { pointerId: 1, pointerType: 'mouse', pressure: 0.5 }); on.dispatchEvent(event);
        };
        const prior = written;
        await React.act(async () => { pointer(canvas, 'pointerdown', 628, 433, 1); });
        // Excalidraw batches pointer moves in animation frames; let each frame run before releasing.
        for (const [x, y] of [[660, 453], [700, 478], [748, 508]]) await React.act(async () => { pointer(canvas, 'pointermove', x!, y!, 1); await new Promise((done) => window.requestAnimationFrame(done)); });
        await React.act(async () => { pointer(window as unknown as EventTarget, 'pointerup', 748, 508, 0); });
        // Wait for the editor's debounced save; source: 내부 문서 `SIMKIT`
        for (let i = 0; i < 300 && written === prior; i++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); });
        const resized = JSON.parse(written).elements as Array<{ type: string; x: number; y: number; width: number; height: number; groupIds: string[] }>;
        const border = resized[0];
        if (border?.width !== 360 || border.height !== 225 || resized.length !== 6 || !resized.every((element) => element.groupIds[0] === border.groupIds[0]) || !resized.slice(3).every((text) => text.x >= border.x && text.y >= border.y && text.x + text.width <= border.x + border.width && text.y + text.height <= border.y + border.height)) return simWorldFailure('Dragging the class handle did not stretch the grouped class');
        ctx.recorder.event('uml-class-stretch', { width: resized[0].width, height: resized[0].height });
        const expected = [
          ['solid', null, null], ['solid', null, 'arrow'], ['dashed', null, 'arrow'],
          ['solid', null, 'triangle_outline'], ['solid', 'diamond_outline', null], ['solid', 'diamond', null],
        ];
        for (const [index, style] of expected.entries()) {
          await React.act(async () => { (host.querySelector('[aria-label="Library"]') as HTMLElement).click(); });
          const preset = host.querySelectorAll('.library-unit__dragger')[index + 6] as HTMLElement;
          if (!preset) return simWorldFailure(`UML arrow preset ${index + 1} was unavailable`);
          const beforeArrow = written;
          await React.act(async () => { preset.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); preset.click(); });
          // Wait for the editor's debounced save; source: 내부 문서 `SIMKIT`
          for (let i = 0; i < 300 && written === beforeArrow; i++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); });
          if (written === beforeArrow) return simWorldFailure(`UML arrow preset ${index + 1} was not saved`);
          const arrow = JSON.parse(written).elements.at(-1);
          if (arrow?.type !== 'arrow' || JSON.stringify([arrow.strokeStyle, arrow.startArrowhead, arrow.endArrowhead]) !== JSON.stringify(style)) return simWorldFailure(`UML arrow preset ${index + 1} did not produce the expected arrow: ${JSON.stringify(arrow)}; count ${JSON.parse(written).elements.length}`);
          // A click on the inserted line reveals its editable endpoints.
          await React.act(async () => { pointer(canvas, 'pointerdown', 500, 350, 1); pointer(canvas, 'pointerup', 500, 350, 0); });
          const beforeDrag = written;
          // Hover first so Excalidraw exposes the selected arrow's endpoint.
          await React.act(async () => { pointer(canvas, 'pointermove', 590, 350, 0); await new Promise((done) => window.requestAnimationFrame(done)); });
          await React.act(async () => { pointer(canvas, 'pointerdown', 590, 350, 1); });
          // Excalidraw batches pointer moves in animation frames; let the frame run before releasing.
          await React.act(async () => { pointer(canvas, 'pointermove', 660, 390, 1); await new Promise((done) => window.requestAnimationFrame(done)); });
          await React.act(async () => { pointer(canvas, 'pointerup', 660, 390, 0); });
          // Wait for the editor's debounced save; source: 내부 문서 `SIMKIT`
          for (let i = 0; i < 300 && written === beforeDrag; i++) await React.act(async () => { await new Promise((done) => setTimeout(done, 20)); });
          const drawn = JSON.parse(written).elements.find((element: { id: string }) => element.id === arrow.id);
          if (written === beforeDrag || !drawn || drawn.width <= 180 || drawn.height <= 0 || JSON.stringify([drawn.strokeStyle, drawn.startArrowhead, drawn.endArrowhead]) !== JSON.stringify(style)) return simWorldFailure(`UML arrow preset ${index + 1} could not be drawn: ${JSON.stringify(drawn)}`);
          ctx.recorder.event('uml-arrow-draw', { index, strokeStyle: drawn.strokeStyle, startArrowhead: drawn.startArrowhead, endArrowhead: drawn.endArrowhead, width: drawn.width, height: drawn.height });
        }
      } finally { await React.act(async () => { root.unmount(); }); }
      const checks = {
        names: JSON.stringify(items.map((item: { name: string }) => item.name)) === JSON.stringify(['Class', 'Use case', 'State', 'Decision', 'Association', 'Directed association', 'Dependency', 'Generalization', 'Aggregation', 'Composition']),
        shapeElements: JSON.stringify(items.slice(1, 4).map((item: { elements: Array<{ type: string; width: number; height: number; roundness: { type: number } | null }> }) => item.elements.map((e) => [e.type, e.width, e.height, e.roundness?.type ?? null]))) === JSON.stringify([[['ellipse', 180, 80, null]], [['rectangle', 180, 80, 3]], [['diamond', 100, 100, null]]]),
        classTypes: JSON.stringify(items[0].elements.map((element: { type: string }) => element.type)) === JSON.stringify(['rectangle', 'line', 'line', 'text', 'text', 'text']),
        classGroup: items[0].elements.every((element: { groupIds: string[] }) => element.groupIds.length === 1 && element.groupIds[0] === items[0].elements[0].groupIds[0]),
        classText: JSON.stringify(items[0].elements.slice(3).map((element: { text: string }) => element.text)) === JSON.stringify(['Class', '+ attribute', '+ operation()']),
        oneArrowEach: items.slice(4).every((item: { elements: unknown[] }) => item.elements.length === 1),
        textInside: items[0].elements.slice(3).every((element: { x: number; y: number; width: number; height: number }) => element.x >= 0 && element.y >= 0 && element.x + element.width <= 240 && element.y + element.height <= 150),
        arrows: JSON.stringify(items.slice(4).map((item: { elements: Array<{ type: string; strokeStyle: string; startArrowhead: string | null; endArrowhead: string | null }> }) => { const e = item.elements[0]; return [e.type, e.strokeStyle, e.startArrowhead, e.endArrowhead]; })) === JSON.stringify([
          ['arrow', 'solid', null, null], ['arrow', 'solid', null, 'arrow'], ['arrow', 'dashed', null, 'arrow'], ['arrow', 'solid', null, 'triangle_outline'], ['arrow', 'solid', 'diamond_outline', null], ['arrow', 'solid', 'diamond', null],
        ]),
      };
      // This is the same group-resize implementation called by the editor's transform handler.
      // It is not public API, so locate the pinned package's development chunk by URL.
      const engineUrl = new URL('../../../../apps/pwa/node_modules/@excalidraw/excalidraw/dist/dev/chunk-4FTI6OG3.js', import.meta.url).href;
      const engine = await import(engineUrl);
      engine.setCustomTextMetricsProvider({ getLineWidth: (text: string) => text.length * 10 });
      const stretch = (handle: string, width: number, height: number) => {
        const elements = structuredClone(items[0].elements);
        const scene = new engine.Scene_default();
        scene.replaceAllElements(elements);
        const originals = new Map(elements.map((element: { id: string }) => [element.id, structuredClone(element)]));
        engine.resizeMultipleElements(elements, scene.getNonDeletedElementsMap(), handle, scene, originals, { nextWidth: width, nextHeight: height });
        const border = elements[0];
        return { handle, border, text: elements.slice(3), inside: border.width === 480 && border.height === 300 && elements.slice(3).every((text: { x: number; y: number; width: number; height: number }) => text.x >= border.x && text.y >= border.y && text.x + text.width <= border.x + border.width && text.y + text.height <= border.y + border.height) };
      };
      const stretched = [stretch('se', 480, 300), stretch('e', 480, 150), stretch('s', 240, 300)];
      ctx.recorder.event('uml-library', { ...checks, stretched: stretched.map((one) => one.inside) });
      if (Object.values(checks).some((ok) => !ok) || stretched.some((one) => !one.inside)) return simWorldFailure(`UML checks failed: ${JSON.stringify({ ...checks, stretched })}`);
      return { ok: true };
    } finally {
      for (const [name, was] of before) { if (was) Object.defineProperty(globals, name, was); else Reflect.deleteProperty(globals, name); }
      window.close();
    }
  },
}];
