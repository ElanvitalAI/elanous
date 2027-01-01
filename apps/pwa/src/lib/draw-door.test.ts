import { expect, test } from 'bun:test';
import { before, handName, isDrawn, oneEarlier, placeDrawn, undrawn } from './draw-door';
import type { AttachmentMeta } from './upload-attachment';

const file = (id: string): AttachmentMeta => ({ id, filename: `${id}.png`, mediaType: 'image/png', size: 1, downloadUrl: '' });
const ids = (row: readonly AttachmentMeta[]) => row.map((one) => one.id);

test('a drawing gets the first free name of its kind', () => {
  expect(handName('drawing', new Set())).toBe('hand-drawing.png');
  expect(handName('marks', new Set(['hand-marks.png', 'hand-marks-2.png', 'hand-drawing-3.png']))).toBe('hand-marks-3.png');
  expect(['hand-drawing.png', 'hand-marks-12.png', 'my-hand-marks.png', 'hand-marks.pdf', undefined].map(isDrawn)).toEqual([true, true, false, false, false]);
});
test('pages keep their order whichever is there first', () => {
  let row = [file('a')];
  for (const page of [2, 0, 1]) row = placeDrawn(row, file(`p${page}`), { page, set: 's' });
  expect(ids(row)).toEqual(['a', 'p0', 'p1', 'p2']);
});
test('marked twice, the picture from before the first marks comes back', () => {
  let row = placeDrawn([file('a'), file('b')], file('m1'), { page: 0, set: 's', instead: 'a' });
  row = placeDrawn(row, file('m2'), { page: 0, set: 't', instead: 'm1' });
  expect([ids(row), before(row[0]!)?.id, before(row[1]!)]).toEqual([['m2', 'b'], 'a', undefined]);
  expect(ids(undrawn(row, 'm2'))).toEqual(['a', 'b']);
});
test('the picture was taken away meanwhile: the marked copy still comes', () => expect(ids(placeDrawn([file('b')], file('m'), { page: 0, set: 's', instead: 'a' }))).toEqual(['b', 'm']));
test('one step earlier, and the first stays first', () => {
  const row = [file('a'), file('b'), file('c')];
  expect([ids(oneEarlier(row, 'c')), ids(oneEarlier(row, 'a')), ids(oneEarlier(row, 'x'))]).toEqual([['a', 'c', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c']]);
});
