import { expect, test } from 'bun:test';
import { applyDrawingOps, type DrawingThing } from './excalidraw-ops.js';

const box = (id: string, x: number, y: number, more = {}): DrawingThing => ({ id, type: 'rectangle', x, y, width: 100, height: 60, version: 1, ...more });
const of = (all: readonly DrawingThing[], id: string) => all.find((one) => one.id === id) as unknown as Record<string, unknown> & { x: number; y: number; points: number[][] };

test('on a picture an arrow points at a place and a ring goes exactly round something', () => {
  const photo: DrawingThing = { id: 'photo', type: 'image', x: 0, y: 0, width: 800, height: 600 };
  const { elements, refused } = applyDrawingOps([photo], [
    { op: 'add-box', id: 'ring', shape: 'ellipse', x: 305, y: 207, width: 90, height: 50 },
    { op: 'add-text', id: 'word', text: '여기', x: 100, y: 100 },
    { op: 'add-arrow', id: 'a', from: 'word', to: { x: 300, y: 230 } },
    { op: 'add-arrow', id: 'b', from: 'word', to: { x: Number.NaN, y: 1 } },
  ]);
  expect([of(elements, 'ring').x, of(elements, 'ring').y, of(elements, 'ring').width]).toEqual([305, 207, 90]);
  expect([of(elements, 'word').x, of(elements, 'word').y]).toEqual([100, 100]);
  const arrow = of(elements, 'a');
  expect([arrow.x + arrow.points.at(-1)![0]!, arrow.y + arrow.points.at(-1)![1]!, arrow.endBinding]).toEqual([300, 230, null]);
  expect(refused.map((one) => [one.step, one.why])).toEqual([[4, 'missing']]);
});

test('a second arrow between two boxes goes round the first; a removed box lets its arrows go', () => {
  const { elements } = applyDrawingOps([box('a', 0, 0), box('b', 300, 0)], [{ op: 'add-arrow', id: 'there', from: 'a', to: 'b' }, { op: 'add-arrow', id: 'back', from: 'b', to: 'a' }]);
  expect([of(elements, 'there').points.length, of(elements, 'back').points.length]).toEqual([2, 3]);
  const after = applyDrawingOps(elements, [{ op: 'remove', id: 'b' }]).elements;
  expect(after.map((one) => one.id)).toEqual(['a', 'there', 'back']);
  expect([of(after, 'there').endBinding, (of(after, 'there').startBinding as { elementId: string }).elementId]).toEqual([null, 'a']);
});

test('what is locked is not moved, and a step nobody understands harms nothing', () => {
  const things = [box('a', 0, 0, { locked: true }), box('b', 300, 0)];
  const { elements, refused } = applyDrawingOps(things, [{ op: 'move', id: 'a', x: 50, y: 50 }, { op: 'paint-the-sky' } as never, null as never, { op: 'set', id: 'b', color: 'no-colour' }]);
  expect(refused.map((one) => one.why)).toEqual(['locked', 'not-understood', 'not-understood', 'not-understood']);
  expect(elements.every((one, i) => one === things[i])).toBe(true);
});

test('a mark round something keeps what is inside seen, and its arrow has its colour', () => {
  const made = applyDrawingOps([], [{ op: 'add-box', id: 'c', shape: 'ellipse', color: 'red', x: 10, y: 10, width: 50, height: 40 }, { op: 'add-arrow', id: 'a', from: { x: 200, y: 200 }, to: { x: 60, y: 50 }, label: '여기', color: 'red' }]).elements;
  expect(made.map((one) => [one.type, one.strokeColor, one.backgroundColor])).toEqual([['ellipse', '#e03131', 'transparent'], ['arrow', '#e03131', 'transparent'], ['text', '#e03131', 'transparent']]);
});
