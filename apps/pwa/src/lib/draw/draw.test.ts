import { expect, test } from 'bun:test';
import { ATTACHMENT_MAX_BYTES } from '../../../../../src/boot/attachment-policy';
import { isPalm } from './finger-first';
import { drawingFile, keepNow, markOf, sketchPath } from './sheet-scene';
import { partOf } from './take-area';

const shown = { x: 100, y: 50, width: 500, height: 400 };
test('the pulled rectangle is given in the pixels of the picture, whichever way it was pulled, and never outside of it', () => {
  const real = { width: 1000, height: 800 };
  expect(partOf({ x: 150, y: 100 }, { x: 250, y: 200 }, shown, real)).toEqual({ x: 100, y: 100, width: 200, height: 200 });
  expect(partOf({ x: 250, y: 200 }, { x: 150, y: 100 }, shown, real)).toEqual({ x: 100, y: 100, width: 200, height: 200 });
  expect(partOf({ x: 0, y: 0 }, { x: 900, y: 900 }, shown, real)).toEqual({ x: 0, y: 0, width: 1000, height: 800 });
});
test('a press without pulling takes nothing', () => { expect(partOf({ x: 150, y: 100 }, { x: 152, y: 101 }, shown, shown)).toBeNull(); });

test('a hand laid down while a finger draws is no stroke; two fingers set down together still move the paper', () => {
  const finger = { id: 1, at: 1000, type: 'touch' };
  expect(isPalm([finger], { id: 2, at: 1600, type: 'touch' }, true)).toBe(true);
  expect(isPalm([finger], { id: 2, at: 1050, type: 'touch' }, true)).toBe(false);
  expect(isPalm([finger], { id: 2, at: 1600, type: 'touch' }, false)).toBe(false);
  expect(isPalm([{ id: 1, at: 1000, type: 'pen' }], { id: 2, at: 1010, type: 'touch' }, true)).toBe(true);
  expect(isPalm([], { id: 2, at: 1600, type: 'touch' }, true)).toBe(false);
  expect(isPalm([finger], { id: 9, at: 1600, type: 'mouse' }, true)).toBe(false);
});
test('something drawn, changed or taken away is seen; a deleted shape counts as gone', () => {
  const one = { id: 'a', version: 1, versionNonce: 5 };
  expect(markOf([one])).toBe(markOf([{ ...one }]));
  expect(markOf([{ ...one, version: 2 }])).not.toBe(markOf([one]));
  expect(markOf([{ ...one, isDeleted: true }])).toBe(markOf([]));
});
test('a kept sketch has the time in its name, and a number when that name is taken', () => {
  const at = new Date(2026, 11, 30, 9, 5);
  expect(sketchPath(at)).toBe('drawings/sketch-2026-12-30-0905.excalidraw');
  expect(sketchPath(at, 2)).toBe('drawings/sketch-2026-12-30-0905-2.excalidraw');
});
test('a line drawn while the sketch is being kept is not taken as kept: closing asks', async () => {
  let things = [{ id: 'a', version: 1, versionNonce: 1 }];
  const quiet = await keepNow(() => things, async () => {});
  expect(quiet.more).toBe(false);
  const kept = await keepNow(() => things, async () => { things = [...things, { id: 'b', version: 1, versionNonce: 2 }]; });
  expect(kept).toEqual({ mark: quiet.mark, more: true });
});
test('a picture too large with its shapes goes without them, and says so', async () => {
  const lib = (withShapes: number) => ({ exportToBlob: async (what: { appState: { exportEmbedScene: boolean } }) => new Blob([new Uint8Array(what.appState.exportEmbedScene ? withShapes : 10)]) }) as never;
  const start = { kind: 'marks' as const, name: 'hand-marks.png', paper: new Set(['p']) }, board = { elements: [{ id: 'p' }, { id: 'a' }], files: {} };
  expect((await drawingFile(lib(20), board, start)).flat).toBe(false);
  const large = await drawingFile(lib(ATTACHMENT_MAX_BYTES + 1), board, start);
  expect([large.flat, large.file.size, large.file.name]).toEqual([true, 10, 'hand-marks.png']);
});
