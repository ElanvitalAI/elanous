// DESIGN-COMPONENTS-FOLLOW — a change of the original reaches every copy; what a copy changed itself stays.
import { expect, test } from 'bun:test';
import { createDesignBoard, type DesignBoard, type DesignLayer } from './design-model.js';
import { applyCanvasOps, type CanvasOp } from './canvas-ops.js';
import { mainsOf } from './design-parts.js';

const AT = '2026-12-28T00:00:00.000Z';
const run = (b: DesignBoard, ops: readonly CanvasOp[]): DesignBoard => applyCanvasOps(b, ops, AT).board;
const all = (layers: readonly DesignLayer[]): readonly DesignLayer[] => layers.flatMap((l) => [l, ...all(l.children ?? [])]);
const get = (b: DesignBoard, id: string): DesignLayer => all(b.frames.flatMap((f) => f.layers)).find((l) => l.id === id)!;
const kid = (l: DesignLayer, of: string): DesignLayer => l.children!.find((c) => c.of === of)!;
/** A card with its name and a round button, the original; one copy beside it and one in another screen. */
const start = (): DesignBoard => run(createDesignBoard({ id: 'parts', projectId: 'p', title: 'parts', updatedAt: AT }), [
  { op: 'add-frame', id: 'one', title: 'one', layers: [{ id: 'card', at: { x: 10, y: 10, w: 100, h: 80 }, style: { fill: '#ffffff', radius: 8 }, children: [{ id: 'name', text: '소금빵', at: { x: 8, y: 8, w: 80, h: 20 } }, { id: 'plus', kind: 'button', text: '+', at: { x: 70, y: 50, w: 24, h: 24 }, style: { fill: '#e0843a' } }] }] },
  { op: 'add-frame', id: 'two', title: 'two', layers: [] },
  { op: 'make-main', frame: 'one', layer: 'card' },
  { op: 'copy-layer', frame: 'one', layer: 'card', id: 'milk', at: { x: 130, y: 10 } }, { op: 'copy-layer', frame: 'one', layer: 'card', id: 'rye', to: 'two', at: { x: 5, y: 5 } },
]);

test('the original changes, both copies follow in one step, and each stays where it stands', () => {
  const b = start();
  expect(mainsOf(b.frames).map((m) => [m.layer.id, m.frame, m.copies])).toEqual([['card', 'one', 2]]);
  const next = run(b, [{ op: 'set-layer', frame: 'one', layer: 'card', at: { x: 40, w: 120 }, style: { fill: '#fff4e5' } }, { op: 'set-layer', frame: 'one', layer: 'plus', style: { fill: '#3d5bd0' }, at: { x: 90 } }]);
  for (const id of ['milk', 'rye']) { const c = get(next, id); expect([c.style!.fill, c.at!.w, kid(c, 'plus').style!.fill, kid(c, 'plus').at!.x]).toEqual(['#fff4e5', 120, '#3d5bd0', 90]); }
  expect([get(next, 'milk').at!.x, get(next, 'rye').at!.x]).toEqual([130, 5]);
});

test('what a copy changed itself stays, the rest still follows, and it can be made like the original again', () => {
  let b = start();
  const name = kid(get(b, 'milk'), 'name').id;
  b = run(b, [{ op: 'set-layer', frame: 'one', layer: name, text: '우유 식빵' }, { op: 'set-layer', frame: 'one', layer: 'milk', style: { fill: '#eeeeee' } }]);
  b = run(b, [{ op: 'set-layer', frame: 'one', layer: 'name', text: '크루아상', style: { color: '#3b2a1a' } }, { op: 'set-layer', frame: 'one', layer: 'card', style: { fill: '#fff4e5', radius: 16 } }]);
  expect([get(b, name).text, get(b, name).style!.color, get(b, 'milk').style]).toEqual(['우유 식빵', '#3b2a1a', { fill: '#eeeeee', radius: 16 }]);
  expect(kid(get(b, 'rye'), 'name').text).toBe('크루아상');
  b = run(b, [{ op: 'like-main', frame: 'one', layer: 'milk' }]);
  expect([kid(get(b, 'milk'), 'name').text, get(b, 'milk').style!.fill, get(b, 'milk').at!.x]).toEqual(['크루아상', '#fff4e5', 130]);
});

test('a layer added to, moved in or taken out of the original does the same in the copies; one a copy threw out stays out', () => {
  let b = start();
  b = run(b, [{ op: 'remove-layer', frame: 'two', layer: kid(get(b, 'rye'), 'plus').id }]);
  b = run(b, [{ op: 'add-layer', frame: 'one', parent: 'card', layer: { id: 'price', text: '3,200원', at: { x: 8, y: 30, w: 80, h: 18 } } }]);
  expect(get(b, 'milk').children!.map((c) => c.of)).toEqual(['name', 'plus', 'price']);
  expect(get(b, 'rye').children!.map((c) => c.of)).toEqual(['name', 'price']);
  b = run(b, [{ op: 'order-layer', frame: 'one', layer: 'price', to: 'back' }, { op: 'remove-layer', frame: 'one', layer: 'name' }]);
  expect(get(b, 'milk').children!.map((c) => c.of)).toEqual(['price', 'plus']);
  expect(new Set(all(b.frames.flatMap((f) => f.layers)).map((l) => l.id)).size).toBe(all(b.frames.flatMap((f) => f.layers)).length);
});

test('a component inside a component follows too, in the copies of the outer one as well', () => {
  let b = run(createDesignBoard({ id: 'deep', projectId: 'p', title: 'deep', updatedAt: AT }), [
    { op: 'add-frame', id: 'one', title: 'one', layers: [{ id: 'dot', at: { x: 0, y: 0, w: 10, h: 10 }, style: { fill: '#111111' } }, { id: 'row', at: { x: 0, y: 40, w: 100, h: 20 }, children: [] }] }, { op: 'make-main', frame: 'one', layer: 'dot' }]);
  b = run(b, [{ op: 'add-layer', frame: 'one', parent: 'row', layer: { id: 'inner', of: 'dot', at: { x: 2, y: 2, w: 10, h: 10 }, style: { fill: '#111111' } } }, { op: 'make-main', frame: 'one', layer: 'row' }, { op: 'copy-layer', frame: 'one', layer: 'row', id: 'row2' }]);
  b = run(b, [{ op: 'set-layer', frame: 'one', layer: 'dot', style: { fill: '#3d5bd0' } }]);
  expect([get(b, 'inner').style!.fill, kid(get(b, 'row2'), 'inner').style!.fill]).toEqual(['#3d5bd0', '#3d5bd0']);
});

test('without its original a copy stays as it is drawn and is free; a copy that is let go no longer follows', () => {
  let b = run(start(), [{ op: 'let-go', frame: 'two', layer: 'rye' }]);
  expect(all([get(b, 'rye')]).map((l) => l.of)).toEqual([undefined, undefined, undefined]);
  b = run(b, [{ op: 'set-layer', frame: 'one', layer: 'card', style: { fill: '#fff4e5' } }]);
  expect([get(b, 'rye').style!.fill, get(b, 'milk').style!.fill]).toEqual(['#ffffff', '#fff4e5']);
  b = run(b, [{ op: 'remove-layer', frame: 'one', layer: 'card' }]);
  expect(all([get(b, 'milk')]).map((l) => [l.of, l.text])).toEqual([[undefined, undefined], [undefined, '소금빵'], [undefined, '+']]);
});
