// DESIGN-WIREFRAME-KIT — scene tests for C1 (4 parts in phone frame), C2 (Shift multi-select align/space + undo), C3 (canvas-ask add-part), E1 (narrow frame <320).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { createDesignStore } from '../../../../../src/design/design-store';
import { createDesignBoard, type DesignLayer } from '../../../../../src/design/design-model';
import { applyCanvasOps } from '../../../../../src/design/canvas-ops';
import { askCanvas } from '../../../../../src/design/canvas-ask';
import { handleDesignBoards } from '../../../../../src/nexus/api/design-boards';
import { studioDoor } from '@/lib/design/studio-door';
import { DesignStudio } from './DesignStudio';

const kept = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event };
let root: import('react-dom/client').Root, host: HTMLElement, folder: string;
const AT = '2026-12-28T00:00:00.000Z';

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.navigator = window.navigator as Navigator;
  Object.defineProperty(globalThis.navigator, 'language', { value: 'ko-KR', configurable: true });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
  folder = mkdtempSync(join(tmpdir(), 'wireframe-kit-scene-'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  Object.assign(globalThis, kept);
  rmSync(folder, { recursive: true, force: true });
});

function makeDoor(board: ReturnType<typeof createDesignBoard>) {
  const store = createDesignStore({ projectRoot: folder });
  store.saveBoard(board);
  const deps = {
    resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }),
    askEdit: async () => '',
  };
  const client = {
    fetchResponse: async (path: string, init?: RequestInit) => {
      const res = await handleDesignBoards(new Request(`http://local${path}`, init), path.split('?')[0]!, deps);
      return res ?? new Response(JSON.stringify({ ok: false }), { status: 404 });
    },
  };
  return { store, door: studioDoor(client as never, board.id) };
}

const click = async (el: Element | null, init: { shiftKey?: boolean } = {}) => {
  expect(el).not.toBeNull();
  await act(async () => {
    const ev = new Event('click', { bubbles: true, cancelable: true });
    if (init.shiftKey) Object.defineProperty(ev, 'shiftKey', { value: true });
    el!.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 10));
  });
};

const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
};

test('C1: phone frame gets top bar, search, card list and bottom tabs by four presses without overlap or overflow', async () => {
  const board = createDesignBoard({
    id: 'wf-c1',
    projectId: 'p',
    title: 'Wireframe C1',
    frames: [{ id: 'phone-1', title: 'Phone', stepId: null, device: 'mobile', width: 390, height: 844, fill: '#ffffff', layers: [] }],
  });
  const { store, door } = makeDoor(board);
  await act(async () => root.render(<DesignStudio board={board} door={door} />));

  await click(host.querySelector('[data-el="design.studio.parts-toggle"]'));
  expect(host.querySelector('[data-el="design.studio.parts-panel"]')).not.toBeNull();

  for (const partId of ['top-bar', 'search', 'list', 'bottom-tabs']) {
    await click(host.querySelector(`[data-el="design.studio.part"][data-part-id="${partId}"]`));
  }
  await settle();

  const saved = store.loadBoard('wf-c1')!;
  const frame = saved.frames[0]!;
  expect(frame.layers.length).toBe(4);
  for (const l of frame.layers) {
    expect(l.at).toBeDefined();
    expect(l.at!.x).toBeGreaterThanOrEqual(0);
    expect(l.at!.x + l.at!.w).toBeLessThanOrEqual(390);
    expect(l.at!.y).toBeGreaterThanOrEqual(0);
    expect(l.at!.y + l.at!.h).toBeLessThanOrEqual(844);
  }
  for (let i = 0; i < frame.layers.length; i += 1) {
    for (let j = i + 1; j < frame.layers.length; j += 1) {
      const a = frame.layers[i]!.at!;
      const b = frame.layers[j]!.at!;
      const noOverlap = a.y + a.h <= b.y || b.y + b.h <= a.y || a.x + a.w <= b.x || b.x + b.w <= a.x;
      expect(noOverlap).toBe(true);
    }
  }
});

test('C2: three Shift-selected layers align and space evenly and one undo brings them back', async () => {
  const board = createDesignBoard({
    id: 'wf-c2',
    projectId: 'p',
    title: 'Wireframe C2',
    frames: [{
      id: 'f1',
      title: 'Frame',
      stepId: null,
      device: 'mobile',
      width: 390,
      height: 844,
      fill: '#ffffff',
      layers: [
        { id: 'box-a', name: 'A', kind: 'container', tokenRefs: {}, at: { x: 20, y: 40, w: 100, h: 40 }, style: { fill: '#e4e4e7' } },
        { id: 'box-b', name: 'B', kind: 'container', tokenRefs: {}, at: { x: 90, y: 120, w: 100, h: 40 }, style: { fill: '#e4e4e7' } },
        { id: 'box-c', name: 'C', kind: 'container', tokenRefs: {}, at: { x: 50, y: 340, w: 100, h: 40 }, style: { fill: '#e4e4e7' } },
      ],
    }],
  });
  const { store, door } = makeDoor(board);
  await act(async () => root.render(<DesignStudio board={board} door={door} />));

  await click(host.querySelector('[data-el="design.studio.layer"][data-layer-id="box-a"]'));
  await click(host.querySelector('[data-el="design.studio.layer"][data-layer-id="box-b"]'), { shiftKey: true });
  await click(host.querySelector('[data-el="design.studio.layer"][data-layer-id="box-c"]'), { shiftKey: true });

  await click(host.querySelector('[data-el="design.studio.align-left"]'));
  await settle();
  const afterAlign = store.loadBoard('wf-c2')!.frames[0]!.layers;
  expect(afterAlign.map((l) => l.at!.x)).toEqual([20, 20, 20]);

  await click(host.querySelector('[data-el="design.studio.space-v"]'));
  await settle();
  const afterSpace = store.loadBoard('wf-c2')!.frames[0]!.layers;
  const ys = afterSpace.map((l) => l.at!.y);
  expect(ys[0]).toBe(40);
  expect(ys[2]).toBe(340);
  expect(ys[1]).toBe(190); // (40 + 40 + 340 - 40) / 2 = 190 -> equal 110px gaps

  await click(host.querySelector('[data-el="design.studio.undo"]'));
  await settle();
  const afterUndo = store.loadBoard('wf-c2')!.frames[0]!.layers;
  expect(afterUndo.map((l) => l.at!.y)).toEqual([40, 120, 340]);
});

test('C3: words for a login screen answer with steps that use the parts', async () => {
  const board = createDesignBoard({ id: 'wf-c3', projectId: 'p', title: 'Wireframe C3', frames: [] });
  let seenSystem = '';
  const answer = await askCanvas(
    board,
    { text: '로그인 화면 와이어프레임' },
    async (system) => {
      seenSystem = system;
      return JSON.stringify({
        say: '로그인 화면 와이어프레임을 만들었습니다.',
        ops: [
          { op: 'add-frame', id: 'login', title: '로그인', width: 390, height: 844, fill: '#ffffff' },
          { op: 'add-part', frame: 'login', part: 'top-bar', lang: 'ko' },
          { op: 'add-part', frame: 'login', part: 'big-heading', lang: 'ko' },
          { op: 'add-part', frame: 'login', part: 'input-form', lang: 'ko' },
        ],
      });
    },
    AT,
  );
  expect(seenSystem).toContain('add-part');
  expect(seenSystem).toContain('input-form');
  expect(answer.ok).toBe(true);
  if (!answer.ok) return;
  expect(answer.ops.some((op) => op.op === 'add-part')).toBe(true);
  const applied = applyCanvasOps(board, answer.ops, AT);
  expect(applied.board.frames[0]!.layers.length).toBe(3);
});

test('E1: a part put into a frame narrower than 320 stays inside the frame', () => {
  const board = createDesignBoard({
    id: 'wf-e1',
    projectId: 'p',
    title: 'Wireframe E1',
    frames: [{ id: 'narrow', title: 'Narrow', stepId: null, device: 'mobile', width: 240, height: 844, fill: '#ffffff', layers: [] }],
  });
  const checkInside = (layers: readonly DesignLayer[], maxW: number): void => {
    for (const l of layers) {
      expect(l.at).toBeDefined();
      expect(l.at!.x).toBeGreaterThanOrEqual(0);
      expect(l.at!.x + l.at!.w).toBeLessThanOrEqual(maxW);
      if (l.children?.length) checkInside(l.children, l.at!.w);
    }
  };
  const { board: next } = applyCanvasOps(board, [
    { op: 'add-part', frame: 'narrow', part: 'top-bar', lang: 'ko' },
    { op: 'add-part', frame: 'narrow', part: 'card-grid', lang: 'en' },
    { op: 'add-part', frame: 'narrow', part: 'table', lang: 'ko' },
    { op: 'add-part', frame: 'narrow', part: 'input-form', lang: 'en' },
  ], AT);
  checkInside(next.frames[0]!.layers, 240);
});
