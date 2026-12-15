// POST-LAND-CORE-45971 (r1 core#4.2 · landed open in #45971 9ad74d80): the canvas preview rendered `layer.text ?? ''`, so every board
// saved before `text` existed opened with its text · button · component labels gone. The real canvas editor (apps/pwa
// DesignCanvasEditor → PreviewLayer) is mounted on a board saved and reopened through the real design store; the DOM is read.
//   DESIGN-LAYER-TEXT-OLD-BOARD  an old board (no `text` on any layer) → the preview shows each text · button · component's name
//                                (an input shows nothing) · a text edit through the property field replaces it · the name stays
//   OLD-BOARD-CLEAR-TEXT         «none on file» ≠ explicit '': the old button's Text field shows its name; clearing it to '' and
//                                saving stores text '' → reopened, the preview stays empty and the field shows ''; an untouched
//                                layer keeps «none on file» (still shows its name)
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { createDesignBoard, type DesignBoard, type DesignLayer } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const editorModule = '../../../../apps/pwa/src/components/design/DesignCanvasEditor.tsx';

const oldBoard = () => createDesignBoard({ id: 'old', projectId: 'project', title: 'Signup', updatedAt: '2026-12-01T00:00:00.000Z', frames: [{
  id: 'frame', title: '가입 화면', stepId: null, device: 'mobile', width: 390, height: 844,
  layers: [{ id: 'root', name: '가입 화면', kind: 'container', tokenRefs: {}, children: [
    { id: 'header', name: '헤더', kind: 'text', tokenRefs: {} },
    { id: 'btn', name: '버튼 (primary)', kind: 'button', tokenRefs: {} },
    { id: 'card', name: '요금 카드', kind: 'component', tokenRefs: {} },
    { id: 'field', name: '이메일 입력', kind: 'input', tokenRefs: {} },
  ] }],
}] });
const leaf = (b: DesignBoard, id: string): DesignLayer | undefined => b.frames[0]!.layers[0]!.children!.find(l => l.id === id);

/** The real editor in a DOM: mount · click · set a property field · save · read the preview. */
async function canvas(projectRoot: string) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://device/app/design/', pretendToBeVisual: true });
  const win = dom.window;
  const KEYS = ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
  const g = globalThis as Record<string, unknown>;
  const w = win as unknown as Record<string, unknown>;
  const saved = Object.fromEntries(KEYS.map(k => [k, g[k]]));
  for (const k of KEYS) {
    const v = typeof w[k] === 'function' && /^[a-z]/.test(k) ? (w[k] as (...a: unknown[]) => unknown).bind(win) : w[k];
    try { g[k] = v; } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }); }
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PWA's React lives in apps/pwa/node_modules (no root types)
  const { createElement, act } = requirePwa('react') as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { createRoot } = requirePwa('react-dom/client') as any;
  const { DesignCanvasEditor } = await import(editorModule);
  const store = createDesignStore({ projectRoot });
  const host = win.document.createElement('div');
  win.document.body.append(host);
  const root = createRoot(host);
  const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;
  const mount = async (board: DesignBoard) => {
    await act(async () => { root.render(createElement(DesignCanvasEditor, { key: board.updatedAt, board, frameId: 'frame', onSave: (b: DesignBoard) => store.saveBoard(b), now: () => '2026-12-15T05:00:00.000Z' })); });
  };
  const click = async (sel: string) => {
    const el = q(sel);
    if (!el) throw new Error(`no ${sel}`);
    await act(async () => { el.dispatchEvent(new win.Event('click', { bubbles: true })); });
  };
  const field = (prop: string) => q(`[data-el="design.canvas.prop.${prop}"]`) as HTMLInputElement | null;
  const setField = async (prop: string, value: string) => {
    const input = field(prop);
    if (!input) throw new Error(`no field ${prop}`);
    input.value = value;
    await act(async () => { input.closest('form')!.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); });
  };
  const preview = (id: string) => q(`[data-el="design.canvas.preview-layer"][data-layer-id="${id}"]`)?.textContent ?? null;
  const close = async () => {
    await act(async () => { root.unmount(); });
    for (const k of KEYS) { try { g[k] = saved[k]; } catch { /* read-only global */ } }
    win.close();
  };
  return { store, mount, click, field, setField, preview, close };
}

const verdict = (observed: unknown, expected: unknown) => JSON.stringify(observed) === JSON.stringify(expected)
  ? { ok: true as const } : { ok: false as const, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`, reason: 'old board text' };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-LAYER-TEXT-OLD-BOARD',
    title: 'A board saved before layer text keeps its labels on the real canvas preview',
    run: async (ctx) => {
      const c = await canvas(mkdtempSync(join(ctx.universeRoot || tmpdir(), 'old-board-')));
      try {
        c.store.saveBoard(oldBoard());
        const old = c.store.loadBoard('old')!;
        await c.mount(old);
        const shown = ['header', 'btn', 'card', 'field'].map(id => [id, leaf(old, id)?.text === undefined, c.preview(id)]);
        await c.click('[data-el="design.canvas.layer"][data-layer-id="btn"]');
        await c.setField('text', '가입하기');
        await c.click('[data-el="design.canvas.save"]');
        const saved = c.store.loadBoard('old')!;
        const observed = { shown, edited: c.preview('btn'), savedBtn: [leaf(saved, 'btn')?.text, leaf(saved, 'btn')?.name] };
        ctx.recorder.event('design.layer-text-old-board', observed);
        return verdict(observed, {
          shown: [['header', true, '헤더'], ['btn', true, '버튼 (primary)'], ['card', true, '요금 카드'], ['field', true, '']],
          edited: '가입하기', savedBtn: ['가입하기', '버튼 (primary)'],
        });
      } finally { await c.close(); }
    },
  },
  {
    id: 'OLD-BOARD-CLEAR-TEXT',
    title: 'An old layer’s text can be cleared to an explicit empty text that survives save and reopen',
    run: async (ctx) => {
      const c = await canvas(mkdtempSync(join(ctx.universeRoot || tmpdir(), 'old-board-clear-')));
      try {
        c.store.saveBoard(oldBoard());
        await c.mount(c.store.loadBoard('old')!);
        await c.click('[data-el="design.canvas.layer"][data-layer-id="btn"]');
        const fieldBefore = c.field('text')?.value ?? null;
        await c.setField('text', '');
        const clearedPreview = c.preview('btn');
        await c.click('[data-el="design.canvas.save"]');
        const reopened = c.store.loadBoard('old')!;
        await c.mount(reopened);
        await c.click('[data-el="design.canvas.layer"][data-layer-id="btn"]');
        const observed = {
          fieldBefore, clearedPreview,
          stored: { btn: leaf(reopened, 'btn')?.text ?? null, headerHasText: leaf(reopened, 'header')?.text !== undefined },
          reopened: { btn: c.preview('btn'), field: c.field('text')?.value ?? null, header: c.preview('header') },
        };
        ctx.recorder.event('design.layer-text-old-board-clear', observed);
        return verdict(observed, {
          fieldBefore: '버튼 (primary)', clearedPreview: '',
          stored: { btn: '', headerHasText: false },
          reopened: { btn: '', field: '', header: '헤더' },
        });
      } finally { await c.close(); }
    },
  },
];
