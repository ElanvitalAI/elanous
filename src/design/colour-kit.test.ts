import { expect, test } from 'bun:test';
import { applyCanvasOps, type CanvasOp } from './canvas-ops';
import { choicesToDrafts } from './choices-to-board';
import { boardColours, COLOUR_PALETTES, coloursOf, goTogether, readColour, recolour, shades, writeColour } from './colour-kit';
import { createDesignBoard } from './design-model';

const AT = '2026-12-28T00:00:00.000Z';
const board = (ops: readonly CanvasOp[]) => applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'b', updatedAt: AT }), ops, AT).board;

test('a colour is read the way people write it, and nothing else is a colour', () => {
  expect(['abc', '#ABCDEF', ' rgb(1, 2, 3) ', 'rgb(255 0 0 / 50%)', 'hsl(0,100%,50%)', 'hsl(-120deg 100% 50%)', '#112233ff'].map(readColour)).toEqual(['#aabbcc', '#abcdef', '#010203', '#ff000080', '#ff0000', '#0000ff', '#112233']);
  expect(['red', '#12345', 'rgb(300 0 0)', 'hsl(0 50 50)', 'url(#x)', ''].map(readColour)).toEqual([null, null, null, null, null, null]);
  for (const form of ['HEX', 'RGB', 'HSL'] as const) expect(readColour(writeColour('#4080bf', form))).toBe('#4080bf');
});

test('steps go from light to dark; palettes hold only real colours, a row fits the panel', () => {
  const light = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) * 2 + parseInt(hex.slice(5, 7), 16);
  const steps = shades('#3d5bd0').map(light);
  expect(steps).toEqual([...steps].sort((a, b) => b - a));
  expect(new Set(goTogether('#3d5bd0')).size).toBe(7);
  for (const { rows } of COLOUR_PALETTES) for (const row of rows) { expect(row.length).toBe(11); expect(row.every((hex) => /^#[0-9a-f]{6}$/.test(hex))).toBe(true); }
});

test('one colour changes everywhere on the board, gradients too, and a locked layer stays', () => {
  const b = board([{ op: 'add-frame', id: 'f', title: 'f', fill: '#ffffff', layers: [
    { id: 'a', at: { x: 0, y: 0, w: 9, h: 9 }, style: { fill: '#E95047' } }, { id: 'g', at: { x: 0, y: 0, w: 9, h: 9 }, style: { gradient: { from: '#e95047', to: '#000000', angle: 0 } } },
    { id: 'l', at: { x: 0, y: 0, w: 9, h: 9 }, style: { fill: '#e95047' } }] }, { op: 'set-layer', frame: 'f', layer: 'l', locked: true }]);
  expect(boardColours(b)[0]).toEqual({ hex: '#e95047', times: 3 });
  const [a, g, l] = applyCanvasOps(b, recolour(b, '#e95047', '#3d5bd0'), AT).board.frames[0]!.layers;
  expect([a!.style!.fill, g!.style!.gradient!.from, l!.style!.fill]).toEqual(['#3d5bd0', '#3d5bd0', '#e95047']);
});

test('a colour of a drawn path changes too, only that one, and not under a fill of the layer', () => {
  const shape = { viewBox: [0, 0, 10, 10] as const, paths: [{ d: 'M0 0H9', fill: '#e95047' }, { d: 'M0 5H9', fill: '#141c42', stroke: '#E95047' }] };
  const b = board([{ op: 'add-frame', id: 'f', title: 'f', layers: [{ id: 'mark', shape }, { id: 'one', shape: { ...shape, paths: [shape.paths[0]!] }, style: { fill: '#22aa66' } }] }]);
  expect(coloursOf(b.frames[0]!.layers).map((c) => [c.hex, c.times])).toEqual([['#e95047', 2], ['#141c42', 1], ['#22aa66', 1]]);
  const [mark, one] = applyCanvasOps(b, recolour(b, '#e95047', '#3d5bd0', ['mark', 'one']), AT).board.frames[0]!.layers;
  expect(mark!.shape!.paths.map((p) => [p.fill, p.stroke])).toEqual([['#3d5bd0', undefined], ['#141c42', '#3d5bd0']]);
  expect(one!.shape!.paths[0]!.fill).toBe('#e95047');
});

test('the choices of a chat become drafts that can be edited, the picked one first and marked', () => {
  const page = { title: '작은 카페', text: '아침마다 굽습니다', button: '예약', bg: '#f8f2e8', fg: '#2c2118', muted: '#6b5b4c', accent: '#96481f', accentOn: '#ffffff', surface: '#fffdf8' };
  const b = board(choicesToDrafts([{ name: '숲', why: '차분함', colors: ['#1f6b4a', '#f2f5ee', '#112211'] }, { name: '첫 화면', page }, { name: '그림' }], [1]));
  expect(b.frames.map((f) => [f.title, f.picked === true])).toEqual([['첫 화면', true], ['숲', false]]);
  expect(b.frames[0]!.layers.map((l) => l.text).filter(Boolean)).toEqual(['작은 카페', '아침마다 굽습니다', '예약']);
  expect(b.frames[1]!.fill).toBe('#f2f5ee');
  expect(b.frames[1]!.layers.filter((l) => l.kind === 'container').map((l) => l.style!.fill)).toEqual(['#1f6b4a', '#f2f5ee', '#112211']);
  expect(choicesToDrafts([{ name: '글만' }, { name: '둘' }])).toEqual([]);
});
