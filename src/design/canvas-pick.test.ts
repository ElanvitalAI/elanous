import { expect, test } from 'bun:test';
import { applyCanvasOps, withPlaces } from './canvas-ops.js';
import { alignSteps, around, gapOf, moveSteps, outermost, pickAt, placed, shared, sizeSteps, spreadSteps, touchedBy } from './canvas-pick.js';
import { coloursOf, recolour } from './colour-kit.js';
import { createDesignBoard, type DesignBoard, type DesignFrame, type DesignLayer } from './design-model.js';

const box = (id: string, x: number, y: number, w: number, h: number, more: Partial<DesignLayer> = {}): DesignLayer => ({ id, name: id, kind: 'container', tokenRefs: {}, at: { x, y, w, h }, ...more });
/** A card that holds a title and a button, and three loose boxes beside it. */
const board: DesignBoard = applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: '2026-12-28T00:00:00.000Z' }),
  [{ op: 'add-frame', id: 'f', title: 'One', width: 400, height: 800 }, { op: 'add-frame', id: 'g', title: 'Two', width: 400, height: 800 }], '2026-12-28T00:00:00.000Z').board;
const withLayers = (layers: readonly DesignLayer[]): DesignBoard => ({ ...board, frames: board.frames.map((f) => (f.id === 'f' ? { ...f, layers } : f)) });
const parts = withLayers([
  box('ground', 0, 0, 400, 800),
  box('card', 20, 100, 200, 120, { style: { fill: '#ffffff' }, children: [box('title', 10, 10, 100, 20, { kind: 'text', text: 'Hi', style: { color: '#111111' } }), box('go', 10, 60, 80, 40, { kind: 'button', text: 'Go', style: { fill: '#3366ff', color: '#ffffff' } })] }),
  box('a', 20, 300, 40, 40), box('b', 90, 310, 40, 40), box('c', 200, 330, 60, 40, { style: { fill: '#3366ff' } }),
]);
const f = parts.frames[0]!;
const after = (b: DesignBoard, ops: Parameters<typeof applyCanvasOps>[1]): DesignFrame => applyCanvasOps(b, ops, '2026-12-28T01:00:00.000Z').board.frames[0]!;
const at = (frame: DesignFrame, id: string) => placed(frame).find((p) => p.id === id)!.box;

test('a press takes the whole group, a second one goes in, and beside a chosen layer it takes the neighbour', () => {
  expect(pickAt(f, 'go', [])).toBe('card');
  expect(pickAt(f, 'go', ['card'])).toBe('card');
  expect(pickAt(f, 'go', ['card'], 'deeper')).toBe('go');
  expect(pickAt(f, 'title', ['go'])).toBe('title');
  expect(pickAt(f, 'go', [], 'deepest')).toBe('go');
  expect(pickAt(f, 'a', ['go'])).toBe('a');
});

test('places are counted on the frame, and what lies in a chosen group is not moved twice', () => {
  expect(at(f, 'go')).toEqual({ x: 30, y: 160, w: 80, h: 40 });
  expect(outermost(f, ['card', 'go', 'a']).map((p) => p.id)).toEqual(['card', 'a']);
  const moved = after(parts, moveSteps(f, ['card', 'go', 'a'], 5, -10));
  expect([at(moved, 'go'), at(moved, 'a')]).toEqual([{ x: 35, y: 150, w: 80, h: 40 }, { x: 25, y: 290, w: 40, h: 40 }]);
});

test('layers of different groups line up on the screen; one alone lines up with what it lies in', () => {
  const lined = after(parts, alignSteps(f, ['go', 'a', 'b'], 'left'));
  expect(['go', 'a', 'b'].map((id) => at(lined, id).x)).toEqual([20, 20, 20]);
  expect(at(after(parts, alignSteps(f, ['go'], 'center')), 'go').x).toBe(20 + 60);
  expect(at(after(parts, alignSteps(f, ['c'], 'right')), 'c').x).toBe(340);
});

test('the same room between all of them, with the ends kept or with a number', () => {
  expect(gapOf(f, ['a', 'b', 'c'], 'x')).toBeNull();
  const even = after(parts, spreadSteps(f, ['c', 'a', 'b'], 'x'));
  expect([gapOf(even, ['a', 'b', 'c'], 'x'), at(even, 'a').x, at(even, 'c').x]).toEqual([50, 20, 200]);
  expect(gapOf(after(parts, spreadSteps(f, ['a', 'b'], 'x', 12)), ['a', 'b'], 'x')).toBe(12);
});

test('several grow with the box around them, and the drag shows what is kept', () => {
  const was = around(outermost(f, ['a', 'c']).map((p) => p.box))!, steps = sizeSteps(f, ['a', 'c'], was, { ...was, w: was.w * 2, h: was.h * 2 });
  const kept = after(parts, steps);
  expect(around([at(kept, 'a'), at(kept, 'c')])).toEqual({ x: 20, y: 300, w: 480, h: 140 });
  expect(placed(withPlaces(f, steps)).map((p) => p.box)).toEqual(placed(kept).map((p) => p.box));
});

test('a drawn rectangle takes whole groups it touches and leaves the ground it lies on', () => {
  expect(touchedBy(f, { x: 10, y: 200, w: 60, h: 120 })).toEqual(['card', 'a']);
});

test('grouping inside a group, and taking a group apart leaves everything where it was seen', () => {
  const grouped = after(parts, [{ op: 'group-layers', frame: 'f', layers: ['title', 'go'], id: 'pair' }]);
  expect([at(grouped, 'pair'), at(grouped, 'go')]).toEqual([{ x: 30, y: 110, w: 100, h: 90 }, at(f, 'go')]);
  const loose = after(parts, [{ op: 'ungroup-layer', frame: 'f', layer: 'card' }]);
  expect(at(loose, 'go')).toEqual(at(f, 'go'));
  expect(loose.layers.map((l) => l.id)).toEqual(['ground', 'card', 'title', 'go', 'a', 'b', 'c']); // the white card stays as a ground of its own
});

test('a copy can go to another frame and to a place', () => {
  const next = applyCanvasOps(parts, [{ op: 'copy-layer', frame: 'f', layer: 'card', id: 'twin', to: 'g', at: { x: 1, y: 2 } }], '2026-12-28T01:00:00.000Z').board;
  expect(at(next.frames[1]!, 'twin')).toEqual({ x: 1, y: 2, w: 200, h: 120 });
  expect(at(next.frames[0]!, 'card')).toEqual(at(f, 'card'));
});

test('a colour changes only in what is chosen, and differing values say so', () => {
  const card = f.layers[1]!;
  expect(coloursOf([card]).map((s) => s.hex).sort()).toEqual(['#111111', '#3366ff', '#ffffff']);
  const next = after(parts, recolour(parts, '#3366ff', '#cc0000', ['card']));
  expect([placed(next).find((p) => p.id === 'go')!.layer.style!.fill, placed(next).find((p) => p.id === 'c')!.layer.style!.fill]).toEqual(['#cc0000', '#3366ff']);
  expect(shared(f.layers.slice(2), (l) => l.at!.h)).toEqual({ value: 40, mixed: false });
  expect(shared(f.layers.slice(2), (l) => l.at!.w).mixed).toBe(true);
});

test('a layer that is called like its words keeps being called so; a name somebody gave stays', () => {
  const b = withLayers([box('t', 0, 0, 90, 20, { kind: 'text', name: 'Hello', text: 'Hello' }), box('u', 0, 30, 90, 20, { kind: 'text', name: 'Title', text: 'Hello' })]);
  expect(after(b, [{ op: 'set-layer', frame: 'f', layer: 't', text: 'Bye' }, { op: 'set-layer', frame: 'f', layer: 'u', text: 'Bye' }]).layers.map((l) => l.name)).toEqual(['Bye', 'Title']);
});
