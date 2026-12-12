// DESIGN-BOARD-FLOW-WIREFRAME — the board's edit session without React: wireframe ids never take over an existing
// frame, a retry never adds a second frame, and a frame with an unsaved edit does not open the canvas.

import { expect, test } from 'bun:test';
import { createDesignBoard, validateDesignBoard, type DesignBoard } from '../../../../desktop/src/design/design-model';
import { createBoardEditSession, wireframeIdForStep, withWireframeForStep } from './board-flow-view';

const loose = (id: string) => ({ id, title: 'Mine', stepId: null, device: 'mobile' as const, width: 390, height: 844, layers: [] });

const board = (): DesignBoard => createDesignBoard({
  id: 'b', projectId: 'p', title: 'B', activeDevice: 'mobile',
  steps: [{ id: 's', title: 'Step', kind: 'screen', frameId: null, nextStepIds: [] }],
  frames: [loose('s-frame'), loose('s-frame-2')],
});

test('make-a-wireframe never reuses a frame that already holds the id', () => {
  const b = board();
  expect(wireframeIdForStep(b, 's')).toBe('s-frame-3');
  const next = withWireframeForStep(b, 's', 't');
  expect(validateDesignBoard(next).ok).toBe(true);
  expect(next.steps[0]!.frameId).toBe('s-frame-3');
  expect(next.frames.filter((f) => f.id.startsWith('s-frame')).map((f) => [f.id, f.stepId, f.title]))
    .toEqual([['s-frame', null, 'Mine'], ['s-frame-2', null, 'Mine'], ['s-frame-3', 's', 'Step']]);
  expect(withWireframeForStep(next, 's', 't')).toBe(next);
});

test('session: failed save keeps the draft, blocks opening, retry stores it once, then the frame opens', async () => {
  const stored: DesignBoard[] = [];
  const opened: string[] = [];
  let fail = true;
  const session = createBoardEditSession({
    board: board(),
    save: async (b) => { if (fail) { fail = false; throw new Error('offline'); } stored.push(b); },
    open: (id) => opened.push(id),
    now: () => 't',
  });
  await session.makeWireframe('s');
  expect(session.getState()).toMatchObject({ saving: false, saveError: 'offline', unsaved: true });
  expect(session.clickFrame('s-frame-3')).toBe('blocked-unsaved');
  await session.makeWireframe('s'); // second press on the unsaved board: no new frame, saves the same draft
  expect(stored).toHaveLength(1);
  expect(stored[0]!.frames.map((f) => f.id)).toEqual(['s-frame', 's-frame-2', 's-frame-3']);
  await session.retry(); // nothing unsaved → no extra save
  expect(stored).toHaveLength(1);
  expect(session.clickFrame('s-frame-3')).toBe('opened');
  expect(session.clickFrame('nope')).toBe('unknown-frame');
  expect(opened).toEqual(['s-frame-3']);
});

test('thumbnail skeleton reads the whole layer tree: shapes by kind, buttons as pills at the bottom', async () => {
  const { wireframeSkeleton } = await import('./board-flow-view');
  const frame = {
    id: 'f', title: 'Sign up', stepId: null, device: 'mobile' as const, width: 390, height: 844,
    layers: [{
      id: 'screen', name: 'Screen', kind: 'container' as const, tokenRefs: {},
      children: [
        { id: 'title', name: 'Title', kind: 'text' as const, tokenRefs: {} },
        { id: 'hero', name: 'Hero', kind: 'image' as const, tokenRefs: {} },
        { id: 'form', name: 'Form', kind: 'container' as const, tokenRefs: {}, children: [
          { id: 'email', name: 'Email', kind: 'input' as const, tokenRefs: {} },
          { id: 'pw', name: 'Password', kind: 'input' as const, tokenRefs: {} },
        ] },
        { id: 'go', name: 'Start', kind: 'button' as const, tokenRefs: {} },
        { id: 'spacer', name: 'Spacer', kind: 'container' as const, tokenRefs: {} },
      ],
    }],
  };
  expect(wireframeSkeleton(frame)).toEqual({
    body: [
      { id: 'title', shape: 'text' }, { id: 'hero', shape: 'block' },
      { id: 'email', shape: 'field' }, { id: 'pw', shape: 'field' }, { id: 'spacer', shape: 'block' },
    ],
    actions: [{ id: 'go', shape: 'action' }],
    omitted: 0,
  });
  // 8 + 6 + 32 = 46px, plus the «+N» line (6 + 10) = 62: the title and the hero fit, nothing else.
  expect(wireframeSkeleton(frame, 62, 0)).toEqual({ body: [{ id: 'title', shape: 'text' }, { id: 'hero', shape: 'block' }], actions: [], omitted: 4 });
  expect(wireframeSkeleton({ ...frame, layers: [] })).toEqual({ body: [], actions: [], omitted: 0 });
});

test('a crowded frame (many blocks, buttons) fits the smallest card: buttons kept, body cut, nothing over budget', async () => {
  const { wireframeSkeleton, wireframeSkeletonHeight, WIREFRAME_BUDGET_PX } = await import('./board-flow-view');
  const layer = (id: string, kind: 'image' | 'input' | 'text' | 'button') => ({ id, name: id, kind, tokenRefs: {} });
  const frame = {
    id: 'f', title: 'Crowded', stepId: null, device: 'mobile' as const, width: 390, height: 844,
    layers: [
      ...Array.from({ length: 8 }, (_, i) => layer(`b${i}`, 'image')),
      layer('ok', 'button'), layer('cancel', 'button'), layer('third', 'button'),
    ],
  };
  const sk = wireframeSkeleton(frame);
  expect(sk.actions.map((a) => a.id)).toEqual(['ok', 'cancel']);
  expect(wireframeSkeletonHeight(sk)).toBeLessThanOrEqual(WIREFRAME_BUDGET_PX);
  // 2 pills (24+6+24 = 54) + the «+N» line (6+10) leave 130px: 3 blocks (32·3 + 6·3 gaps = 114) fit, a 4th does not.
  expect(sk.body.map((b) => b.id)).toEqual(['b0', 'b1', 'b2']);
  expect(sk.omitted).toBe(6);
  expect(wireframeSkeletonHeight(sk) + 6 + 10).toBeLessThanOrEqual(WIREFRAME_BUDGET_PX);
});

test('at most six body shapes even when more would fit (seven text lines → six and «+1»)', async () => {
  const { wireframeSkeleton } = await import('./board-flow-view');
  const frame = {
    id: 'f', title: 'Text', stepId: null, device: 'mobile' as const, width: 390, height: 844,
    layers: Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, name: `t${i}`, kind: 'text' as const, tokenRefs: {} })),
  };
  const sk = wireframeSkeleton(frame);
  expect(sk.body.map((b) => b.id)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5']);
  expect(sk.omitted).toBe(1);
});
