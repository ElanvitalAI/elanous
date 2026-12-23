import { expect, test } from 'bun:test';
import type { DesignBoard } from './design-model.js';
import { comparePins, type ScreenMeasure } from './three-screens.js';

const board: DesignBoard = { schema: 1, id: 'b', projectId: 'p', title: 'Board', activeDevice: 'desktop', themeTokens: {}, components: {}, updatedAt: 'now', steps: [], frames: [{ id: 'f', title: 'Frame', stepId: null, device: 'desktop', width: 800, height: 900, layers: [{ id: 'button', name: 'Button', kind: 'button', tokenRefs: {}, dataEl: 'button', bounds: { x: 10, y: 100, width: 80, height: 40 } }] }] };
const box = { x: 10, y: 100, width: 80, height: 40 };
const measures: ScreenMeasure[] = [
  { screen: 'mac', ok: true, layers: { button: box } },
  { screen: 'windows', ok: true, layers: { button: { ...box, y: 130 } } },
  { screen: 'phone', ok: true, layers: { button: { ...box, x: 380 } } },
];
test('stable screen differences and outside edge', () => {
  const expected: ReturnType<typeof comparePins> = { pins: [{ screen: 'windows', dataEl: 'button', kind: 'moved', by: 30 }, { screen: 'phone', dataEl: 'button', kind: 'moved', by: 370 }, { screen: 'phone', dataEl: 'button', kind: 'outside', by: 70 }], notMeasured: [] };
  expect(comparePins(board, 'f', measures, 4)).toEqual(expected);
  expect(comparePins(board, 'f', [...measures].reverse(), 4)).toEqual(expected);
});
test('missing layers and unanswered or malformed screens are distinct', () => {
  expect(comparePins(board, 'f', [{ screen: 'mac', ok: true, layers: {} }, { screen: 'windows', ok: false, layers: {} }], 4)).toEqual({ pins: [{ screen: 'mac', dataEl: 'button', kind: 'missing', by: 0 }], notMeasured: ['windows', 'phone'] });
  expect(comparePins(board, 'f', [{ screen: 'mac', ok: true, layers: { button: { ...box, x: NaN } } }], 4).notMeasured).toEqual(['mac', 'windows', 'phone']);
});
test('a layer without design bounds is never a successful measurement', () => {
  const frame = board.frames[0]!;
  const noBounds = { ...board, frames: [{ ...frame, layers: frame.layers.map(({ bounds: _bounds, ...layer }) => layer) }] };
  expect(comparePins(noBounds, 'f', measures, 4)).toEqual({ pins: [], notMeasured: ['mac', 'windows', 'phone'] });
});
test('tolerance and size are measured in pixels', () => {
  expect(comparePins(board, 'f', [{ screen: 'mac', ok: true, layers: { button: { ...box, y: 104, width: 85 } } }], 4).pins).toEqual([{ screen: 'mac', dataEl: 'button', kind: 'size', by: 5 }]);
});
