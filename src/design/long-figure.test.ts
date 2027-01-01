import { expect, test } from 'bun:test';
import { createDesignBoard } from './design-model.js';
import { applyCanvasOps } from './canvas-ops.js';
import { frameSvg, isLongFigure } from './free-canvas.js';

const at = '2026-12-28T00:00:00.000Z';
test('long figures preserve their space and full value, while words still grow', () => {
  const figure = '123456789012345678901234567890';
  const board = createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: at });
  const made = applyCanvasOps(board, [{ op: 'add-frame', id: 'f', title: 'F', width: 320, height: 240, layers: [
    { id: 'number', kind: 'text', text: '0', at: { x: 0, y: 0, w: 50, h: 24 } },
    { id: 'next', kind: 'text', text: 'Next', at: { x: 0, y: 30, w: 100, h: 24 } },
  ] }], at).board;
  const saved = applyCanvasOps(made, [{ op: 'set-layer', frame: 'f', layer: 'number', text: figure }], at).board;
  expect(saved.frames[0]!.layers[0]!.at!.h).toBe(24);
  expect(saved.frames[0]!.layers[1]!.at!.y).toBe(30);
  const svg = frameSvg(saved, saved.frames[0]!);
  expect(svg).toContain('<foreignObject x="0" y="0" width="50" height="24">');
  expect(svg).toContain('overflow:auto;scrollbar-width:none;white-space:nowrap');
  expect(svg).toContain(figure);
  const prose = applyCanvasOps(made, [{ op: 'set-layer', frame: 'f', layer: 'number', text: 'several ordinary words that need more room' }], at).board;
  expect(prose.frames[0]!.layers[0]!.at!.h).not.toBe(made.frames[0]!.layers[0]!.at!.h);
});

test('only a numeric figure too wide for the place uses scrolling', () => {
  expect(isLongFigure('', 50, 16)).toBe(false);
  expect(isLongFigure('0', 50, 16)).toBe(false);
  expect(isLongFigure('$1,234,567.89', 50, 16)).toBe(true);
  expect(isLongFigure('normal words', 50, 16)).toBe(false);
  expect(isLongFigure('123456\n789012', 50, 16)).toBe(false);
});
