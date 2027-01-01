import { expect, test } from 'bun:test';
import { canBeMarked, drawnLine, middleOf, pageAnchor, placeOfQuote, strokeAt, strokeIn } from './finger-mark';

test('a mark goes along with its line, also when the line becomes wider', () => {
  const drawn = [{ x: 120, y: 210 }, { x: 160, y: 205 }, { x: 180, y: 225 }], stroke = strokeIn(drawn, { left: 100, top: 200, width: 400, height: 40 });
  expect(strokeAt(stroke, { left: 100, top: 200, width: 400, height: 40 }, { left: 0, top: 0 })).toEqual(drawn);
  expect(strokeAt(stroke, { left: 100, top: -300, width: 800, height: 40 }, { left: 50, top: 10 })[0]).toEqual({ x: 90, y: -300 });
});

test('the place of a mark: the only line, or the one with the same lines around it', () => {
  const quote = { kind: 'quote', quote: 'same', before: 'b\n', after: '\nc' } as const;
  expect(placeOfQuote('a\nsame\n', quote)).toBe(2);
  expect(placeOfQuote('a\nsame\nb\nsame\nc', quote)).toBe(9);
  expect(placeOfQuote('same\nsame', quote)).toBeNull();
  expect(placeOfQuote('gone', quote)).toBeNull();
});

test('a mere press is a small ring around the place; a drawn line stays as it is', () => {
  const ring = drawnLine([{ x: 50, y: 50 }, { x: 52, y: 51 }]);
  expect(ring).toHaveLength(17);
  expect(middleOf(ring)).toEqual({ x: 50, y: 50 });
  const line = [{ x: 0, y: 0 }, { x: 40, y: 0 }];
  expect(drawnLine(line)).toBe(line);
});

test('in a PDF the page under the mark is meant, not a small one at the side', () => {
  const page = (n: number, top: number, side: boolean) => ({ dataset: { page: String(n) }, closest: () => (side ? {} : null), getBoundingClientRect: () => ({ left: 0, top, width: 200, height: 300 }) });
  const surface = { querySelectorAll: () => [page(1, 300, true), page(1, 0, false), page(2, 310, false)] } as unknown as Element;
  expect(pageAnchor(surface, 100, 460)).toEqual({ kind: 'page-area', page: 2, x: 0.5, y: 0.5 });
  expect(pageAnchor(surface, 100, 304)).toMatchObject({ page: 1 });
});

test('only documents with lines or pages can be marked', () => {
  expect((['markdown', 'pdf', 'excalidraw', 'board', 'canvas', 'mermaid', 'drawio', 'plantuml'] as const).filter(canBeMarked)).toEqual(['markdown', 'pdf']);
});
