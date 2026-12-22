// DESIGN-BOARD-FLOW-WIREFRAME — real clicks on the ED3 board: step ↔ frame selection both ways, a frame click opens
// the canvas on that frame, the two edges («make a wireframe» slot · «Unassigned» row), and a failed save retried
// without a duplicate step or frame. linkedom DOM ⊕ react-dom, same setup as `DirectionCards.test.tsx`.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { DesignBoardView } from './DesignBoardView';
import { parseHTML } from 'linkedom';
import { createDesignBoard, validateDesignBoard, type DesignBoard, type DesignFrame } from '../../../../../src/design/design-model';

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalNavigator = globalThis.navigator;
const originalHTMLElement = globalThis.HTMLElement;
const originalNode = globalThis.Node;
const originalEvent = globalThis.Event;
const originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;

let root: import('react-dom/client').Root;
let host: HTMLElement;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  globalThis.window = window as unknown as Window & typeof globalThis;
  globalThis.document = window.document as unknown as Document;
  globalThis.navigator = window.navigator as Navigator;
  globalThis.HTMLElement = window.HTMLElement as typeof HTMLElement;
  globalThis.Node = window.Node as typeof Node;
  globalThis.Event = window.Event as typeof Event;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  if (originalWindow === undefined) delete (globalThis as { window?: Window }).window;
  else globalThis.window = originalWindow;
  if (originalDocument === undefined) delete (globalThis as { document?: Document }).document;
  else globalThis.document = originalDocument;
  if (originalNavigator === undefined) delete (globalThis as { navigator?: Navigator }).navigator;
  else globalThis.navigator = originalNavigator;
  if (originalHTMLElement === undefined) delete (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  else globalThis.HTMLElement = originalHTMLElement;
  if (originalNode === undefined) delete (globalThis as { Node?: typeof Node }).Node;
  else globalThis.Node = originalNode;
  globalThis.Event = originalEvent;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
});

const frame = (id: string, stepId: string | null): DesignFrame => ({
  id, title: `${id} screen`, stepId, device: 'mobile', width: 390, height: 844,
  layers: [
    { id: `${id}-f1`, name: 'Field', kind: 'input', tokenRefs: {}, dataEl: `t.${id}.f1` },
    { id: `${id}-go`, name: 'Go', kind: 'button', tokenRefs: {}, dataEl: `t.${id}.go` },
  ],
});

/** Signup flow: 3 linked steps, one step without a frame, one frame without a step. Stored order ≠ flow order. */
function sampleBoard(): DesignBoard {
  return createDesignBoard({
    id: 'board-1', projectId: 'p1', title: 'Signup', activeDevice: 'mobile',
    steps: [
      { id: 'pay', title: 'Payment', kind: 'screen', frameId: 'f-pay', nextStepIds: ['done'] },
      { id: 'land', title: 'Landing', kind: 'screen', frameId: 'f-land', nextStepIds: ['join'], stickies: ['Add social sign-up?'] },
      { id: 'join', title: 'Join', kind: 'screen', frameId: 'f-join', nextStepIds: ['pay'] },
      { id: 'done', title: 'Done', kind: 'screen', frameId: null, nextStepIds: [] },
    ],
    frames: [frame('f-land', 'land'), frame('f-join', 'join'), frame('f-pay', 'pay'), frame('f-loose', null)],
  });
}

async function mount(board: DesignBoard, onSave: (b: DesignBoard) => Promise<DesignBoard | void>, onOpenFrame: (id: string) => void = () => {}) {
  const { DesignBoardView } = await import('./DesignBoardView');
  await act(async () => {
    root.render(<DesignBoardView board={board} onSave={onSave} onOpenFrame={onOpenFrame} now={() => '2026-12-12T00:00:00.000Z'} />);
  });
}

const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;
const qa = (sel: string) => [...host.querySelectorAll(sel)] as HTMLElement[];
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => { el!.dispatchEvent(new window.Event('click', { bubbles: true })); });
};

test('steps draw in flow order with their frames below, stickies under the step', async () => {
  await mount(sampleBoard(), async () => {});
  expect(qa('[data-el="design.board.step"]').map((b) => b.textContent)).toEqual(['Landing', 'Join', 'Payment', 'Done']);
  expect(qa('[data-el="design.board.wireframes"] > li').map((li) => li.getAttribute('data-step-id'))).toEqual(['land', 'join', 'pay', 'done']);
  expect(qa('[data-el="design.board.wireframes"] [data-el="design.board.frame"]').map((b) => b.getAttribute('data-linked-step')))
    .toEqual(['land', 'join', 'pay']);
  expect(qa('[data-el="design.board.sticky"]').map((p) => p.textContent)).toEqual(['Add social sign-up?']);
  // ED3 thumbnail: the frame's layers as grey shapes — field box then the button pill.
  expect(qa('[data-frame-id="f-land"] [data-el="design.board.thumb"] [data-shape]').map((e) => e.getAttribute('data-shape')))
    .toEqual(['field', 'action']);
});

test('picking a step lights its frame, picking a frame lights its step and opens the canvas on that frame', async () => {
  const opened: string[] = [];
  await mount(sampleBoard(), async () => {}, (id) => opened.push(id));

  await click(q('[data-el="design.board.step"][data-step-id="join"]'));
  expect(q('[data-el="design.board.step"][data-step-id="join"]')!.getAttribute('aria-pressed')).toBe('true');
  expect(q('[data-el="design.board.frame"][data-frame-id="f-join"]')!.getAttribute('aria-pressed')).toBe('true');
  expect(q('[data-el="design.board.frame"][data-frame-id="f-land"]')!.getAttribute('aria-pressed')).toBe('false');
  expect(opened).toEqual([]);

  const second = qa('[data-el="design.board.wireframes"] [data-el="design.board.frame"]')[1]!;
  await click(second);
  expect(opened).toEqual(['f-join']);
  expect(second.getAttribute('data-href')).toBe('/design/canvas?board=board-1&frame=f-join');

  await click(q('[data-el="design.board.frame"][data-frame-id="f-pay"]'));
  expect(opened).toEqual(['f-join', 'f-pay']);
  expect(q('[data-el="design.board.step"][data-step-id="pay"]')!.getAttribute('aria-pressed')).toBe('true');
  expect(q('[data-el="design.board.step"][data-step-id="join"]')!.getAttribute('aria-pressed')).toBe('false');
});

test('edges: a step without a frame shows the make-a-wireframe slot · a frame without a step sits in Unassigned', async () => {
  const opened: string[] = [];
  await mount(sampleBoard(), async () => {}, (id) => opened.push(id));
  expect(qa('[data-el="design.board.make-wireframe"]').map((b) => b.getAttribute('data-step-id'))).toEqual(['done']);
  expect(q('[data-el="design.board.make-wireframe"]')!.textContent).toContain('와이어프레임 만들기');
  const unassigned = q('[data-el="design.board.unassigned"]');
  expect(unassigned!.textContent).toContain('미배정');
  expect(qa('[data-el="design.board.unassigned"] [data-el="design.board.frame"]').map((b) => b.getAttribute('data-frame-id'))).toEqual(['f-loose']);
  await click(q('[data-el="design.board.unassigned"] [data-el="design.board.frame"]'));
  expect(opened).toEqual(['f-loose']);
});

test('make-a-wireframe saves a linked frame; unsaved frames do not open; a failed save retried keeps one step and one frame each', async () => {
  const saves: DesignBoard[] = [];
  const opened: string[] = [];
  let failNext = true;
  await mount(sampleBoard(), async (b) => {
    saves.push(b);
    if (failNext) { failNext = false; throw new Error('disk full'); }
    return b;
  }, (id) => opened.push(id));

  await click(q('[data-el="design.board.make-wireframe"][data-step-id="done"]'));
  expect(q('[data-el="design.board.save-error"]')!.textContent).toContain('disk full');
  // The edit stays on screen: the slot became a frame and is not offered again.
  expect(q('[data-el="design.board.make-wireframe"]')).toBeNull();

  // Unsaved: clicking the new frame (or any frame) only selects — the canvas reads the stored board.
  await click(q('[data-el="design.board.frame"][data-frame-id="done-frame"]'));
  await click(q('[data-el="design.board.frame"][data-frame-id="f-join"]'));
  expect(opened).toEqual([]);
  expect(q('[data-el="design.board.save-first"]')).not.toBeNull();

  await click(q('[data-el="design.board.retry"]'));
  expect(q('[data-el="design.board.save-error"]')).toBeNull();
  expect(saves).toHaveLength(2);

  await click(q('[data-el="design.board.frame"][data-frame-id="done-frame"]'));
  expect(opened).toEqual(['done-frame']);

  const stored = saves[1]!;
  expect(validateDesignBoard(stored).ok).toBe(true);
  expect(stored.steps.map((s) => s.id).sort()).toEqual(['done', 'join', 'land', 'pay']);
  expect(stored.frames.map((f) => f.id).sort()).toEqual(['done-frame', 'f-join', 'f-land', 'f-loose', 'f-pay']);
  expect(stored.steps.find((s) => s.id === 'done')!.frameId).toBe('done-frame');
  expect(stored.frames.find((f) => f.id === 'done-frame')!.stepId).toBe('done');
  expect(saves[0]).toEqual(stored);
  expect(qa('[data-el="design.board.frame"][data-frame-id="done-frame"]')).toHaveLength(1);
});

test('arrows follow real nextStepIds: a branch shows «→ title», unconnected neighbours get no arrow', async () => {
  const board = createDesignBoard({
    id: 'b2', projectId: 'p', title: 'Branch', activeDevice: 'mobile',
    steps: [
      { id: 'a', title: 'Start', kind: 'decision', frameId: null, nextStepIds: ['b', 'c'] },
      { id: 'b', title: 'Left', kind: 'screen', frameId: null, nextStepIds: [] },
      { id: 'c', title: 'Right', kind: 'screen', frameId: null, nextStepIds: [] },
      { id: 'z', title: 'Island', kind: 'screen', frameId: null, nextStepIds: [] },
    ],
  });
  await mount(board, async () => {});
  expect(qa('[data-el="design.board.step"]').map((b) => b.getAttribute('data-step-id'))).toEqual(['a', 'b', 'c', 'z']);
  expect(qa('[data-el="design.board.edge"]')).toHaveLength(1); // a → b only
  expect(qa('[data-el="design.board.branch"]').map((e) => e.getAttribute('data-to'))).toEqual(['c']);
});

test('while a save is still pending, clicking the new frame (or another) does not open the canvas', async () => {
  const opened: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((r) => { release = r; });
  await mount(sampleBoard(), async (b) => { await pending; return b; }, (id) => opened.push(id));

  await click(q('[data-el="design.board.make-wireframe"][data-step-id="done"]'));
  expect(q('[data-el="design.board.saving"]')).not.toBeNull();
  await click(q('[data-el="design.board.frame"][data-frame-id="done-frame"]'));
  await click(q('[data-el="design.board.frame"][data-frame-id="f-land"]'));
  expect(opened).toEqual([]);

  await act(async () => { release(); await pending; });
  expect(q('[data-el="design.board.saving"]')).toBeNull();
  await click(q('[data-el="design.board.frame"][data-frame-id="done-frame"]'));
  expect(opened).toEqual(['done-frame']);
});

test('thumbnails: an empty frame draws no shapes · a deep tree draws depth-first · shapes keep their height', async () => {
  const deep = createDesignBoard({
    id: 'b3', projectId: 'p', title: 'Deep', activeDevice: 'mobile',
    steps: [
      { id: 'a', title: 'Empty', kind: 'screen', frameId: 'fe', nextStepIds: ['b'] },
      { id: 'b', title: 'Deep', kind: 'screen', frameId: 'fd', nextStepIds: [] },
    ],
    frames: [
      { id: 'fe', title: 'Empty', stepId: 'a', device: 'mobile', width: 390, height: 844, layers: [] },
      { id: 'fd', title: 'Deep', stepId: 'b', device: 'mobile', width: 390, height: 844, layers: [
        { id: 'root', name: 'Root', kind: 'container', tokenRefs: {}, dataEl: 't.root', children: [
          { id: 'h', name: 'Heading', kind: 'text', tokenRefs: {} },
          { id: 'card', name: 'Card', kind: 'container', tokenRefs: {}, dataEl: 't.card', children: [
            { id: 'img', name: 'Image', kind: 'image', tokenRefs: {} },
            { id: 'inner', name: 'Inner', kind: 'container', tokenRefs: {}, dataEl: 't.inner', children: [
              { id: 'q', name: 'Query', kind: 'input', tokenRefs: {}, dataEl: 't.q' },
              { id: 'ok', name: 'OK', kind: 'button', tokenRefs: {}, dataEl: 't.ok' },
            ] },
          ] },
          { id: 'foot', name: 'Footnote', kind: 'text', tokenRefs: {} },
        ] },
      ] },
    ],
  });
  await mount(deep, async () => {});
  expect(qa('[data-frame-id="fe"] [data-el="design.board.thumb"] [data-shape]')).toHaveLength(0);
  const shapes = qa('[data-frame-id="fd"] [data-el="design.board.thumb"] [data-shape]');
  expect(shapes.map((e) => e.getAttribute('data-shape'))).toEqual(['text', 'block', 'field', 'text', 'action']);
  expect(shapes.every((e) => e.className.split(' ').includes('shrink-0'))).toBe(true);
  expect(shapes.map((e) => (e.getAttribute('style') ?? '').replace(/\s/g, ''))).toEqual(['height:8px', 'height:32px', 'height:20px', 'height:8px', 'height:24px']);
  expect(q('[data-frame-id="fd"] [data-part="omitted"]')).toBeNull();
});

test('a thumbnail with seven text layers draws six lines and «+1»', async () => {
  const board = createDesignBoard({
    id: 'b4', projectId: 'p', title: 'Text', activeDevice: 'mobile',
    steps: [{ id: 'a', title: 'Text', kind: 'screen', frameId: 'ft', nextStepIds: [] }],
    frames: [{ id: 'ft', title: 'Text', stepId: 'a', device: 'mobile', width: 390, height: 844,
      layers: Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, name: `t${i}`, kind: 'text' as const, tokenRefs: {} })) }],
  });
  await mount(board, async () => {});
  expect(qa('[data-frame-id="ft"] [data-shape="text"]')).toHaveLength(6);
  expect(q('[data-frame-id="ft"] [data-part="omitted"]')!.textContent).toBe('+1');
});

import { testDesktopDeviceIds } from '../../../../../test/design-device-frames-regression';
testDesktopDeviceIds();


test('captured screen sits beside the mockup and two offending layers are highlighted', async () => {
  const board = sampleBoard();
  const target = board.frames[0]!;
  const verification = {
    runId: 'live-proof', recipeId: 'review', outside: [],
    screenshot: 'data:image/png;base64,c2NyZWVu',
    cards: target.layers.map(layer => ({ dataEl: layer.dataEl!, detail: 'Width is below the mockup contract' })),
  };
  const verified = { ...board, frames: board.frames.map(f => f.id === target.id ? { ...f, verification } : f) };
  const render = async (value: DesignBoard) => {
    await act(async () => { root.render(<DesignBoardView board={value} onSave={async () => {}} onOpenFrame={() => {}} locale="en" />); });
  };
  await render(verified);
  const img = host.querySelector('[data-el="design.board.screen-capture"]')!;
  expect(img.getAttribute('src')).toBe(verification.screenshot);
  expect(img.closest('[data-el="design.board.screen-comparison"]')!.querySelector('[data-el="design.board.thumb"]')).not.toBeNull();
  const highlighted = Array.from(host.querySelectorAll('[data-screen-mismatch]'));
  expect(highlighted.map(node => node.getAttribute('data-screen-mismatch')).sort()).toEqual(target.layers.map(layer => layer.dataEl!).sort());
  expect(highlighted).toHaveLength(2);
  for (const node of highlighted) expect(node.getAttribute('style')).toContain('outline:');
  await render({ ...verified, frames: verified.frames.map(f => f.id === target.id ? { ...f, verification: { ...verification, cards: [] } } : f) });
  expect(host.querySelectorAll('[data-screen-mismatch]')).toHaveLength(0);
  expect(host.querySelector('[data-el="design.board.screen-capture"]')).not.toBeNull();
});
