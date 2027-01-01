// DESIGN-LETTERS-TRUE — lines break where the face really ends, code stays in a code face, and spaces a person typed stay.
import { expect, test } from 'bun:test';
import { applyCanvasOps } from './canvas-ops.js';
import { createDesignBoard, type DesignLayer } from './design-model.js';
import { fontStack, frameSvg, wordsWidth, wrapText } from './free-canvas.js';

const AT = '2026-12-28T00:00:00.000Z';
const draw = (layers: readonly object[]) => applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT }), [{ op: 'add-frame', id: 'f', title: 'F', width: 390, height: 844, layers: layers as never }], AT).board;
const layer = (b: ReturnType<typeof draw>): DesignLayer => b.frames[0]!.layers[0]!;

test('a Korean line runs to the end of its box: Pretendard draws a syllable 0.87 of its size wide, not a whole one', () => {
  const line = '오늘 아침에 구운 빵을 바로 드려요'; // 14 syllables and 5 spaces: 14 x 13.92 + 5 x 4
  expect(wordsWidth(line, 16)).toBeCloseTo(214.9, 0);
  expect(wrapText(line, 216, 16)).toEqual([line]);
  expect(wrapText(line, 200, 16)).toEqual(['오늘 아침에 구운 빵을 바로', '드려요']);
});

test('bold letters and set-apart letters take more room', () => {
  expect([wordsWidth('MWmw', 100), wordsWidth('MWmw', 100, { weight: 700 })].map(Math.round)).toEqual([338, 358]);
  expect(wordsWidth('abcd', 10, { spacing: 2 }) - wordsWidth('abcd', 10)).toBeCloseTo(8);
  expect(wordsWidth('il', 10, { family: 'JetBrains Mono' })).toBeCloseTo(12);
});

test('a word longer than the line breaks inside a text, and stays whole on a button', () => {
  const long = 'https://example.com/a/very/long/address';
  expect(wrapText(long, 120, 16, {}, true)).toEqual(['https://example.', 'com/a/very/long', '/address']);
  expect(wrapText(long, 120, 16)).toEqual([long]);
});

test('code keeps a code face and a serif stays a serif; anything else falls back to ours', () => {
  expect(fontStack('JetBrains Mono')).toMatch(/^"JetBrains Mono", "JetBrainsMono Nerd Font".*monospace$/u);
  expect(fontStack('Pretendard')).toMatch(/^"Pretendard Variable", "Pretendard".*sans-serif$/u);
  expect(fontStack('Georgia')).toMatch(/^"Georgia".* serif$/u);
  expect(fontStack('Noto Sans Serif Display')).toMatch(/sans-serif$/u);
  expect(fontStack('sans-serif')).toMatch(/^"Pretendard Variable"/u);
});

test('spaces that stand together, and at the head of a line, are drawn', () => {
  const board = draw([{ id: 'code', text: 'if (a) {\n  b;    // c\n}', at: { x: 0, y: 0, w: 380, h: 80 }, style: { font: 'JetBrains Mono Regular 14' } }]);
  expect(frameSvg(board, board.frames[0]!)).toContain('\u00a0\u00a0b;\u00a0\u00a0\u00a0\u00a0// c');
});

test('the words of an input are drawn', () => {
  const board = draw([{ id: 'mail', kind: 'input', text: '메일 주소', at: { x: 24, y: 24, w: 300, h: 48 } }]);
  expect(frameSvg(board, board.frames[0]!)).toContain('>메일 주소</text>');
});

test('a text gets the room its words need, and keeps what a person gave it', () => {
  const long = '오븐에서 막 나온 빵은 한 시간 안에 드시는 것이 가장 맛있습니다. 남은 빵은 종이봉투에 넣어 두세요.';
  const board = draw([{ id: 't', text: long, at: { x: 24, y: 24 } }]);
  expect(layer(board).at!.h).toBe(2 * 24);
  const set = (step: object) => layer(applyCanvasOps(board, [{ op: 'set-layer', frame: 'f', layer: 't', ...step } as never], AT).board).at!.h;
  expect(set({ text: `${long} ${long}` })).toBeGreaterThan(layer(board).at!.h);
  expect(set({ text: '짧게' })).toBe(layer(board).at!.h);
  expect(set({ text: `${long} ${long}`, at: { h: 24 } })).toBe(24);
});

test('words of an older drawing keep the lines they were drawn with until somebody changes them', () => {
  const line = '오늘 아침에 구운 빵을 바로 드려요', now = draw([{ id: 't', text: line, at: { x: 0, y: 0, w: 216, h: 48 } }]);
  const { measured: _new, ...older } = layer(now), old = { ...now, frames: [{ ...now.frames[0]!, layers: [older] }] };
  const lines = (b: typeof now): number => frameSvg(b, b.frames[0]!).split('<text').length - 1;
  const set = (step: object) => applyCanvasOps(old, [{ op: 'set-layer', frame: 'f', layer: 't', ...step } as never], AT).board;
  expect([lines(now), lines(old), lines(set({ style: { color: '#333333' } })), lines(set({ at: { x: 40 } })), lines(set({ at: { w: 217 } })), lines(set({ text: `${line}` }))]).toEqual([1, 2, 2, 2, 1, 1]);
});
