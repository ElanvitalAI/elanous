// DESIGN-CANVAS-CHECK — the check finds what a person would trip over, says nothing about a good drawing, and each repair ends its finding.
import { expect, test } from 'bun:test';
import { checkDrawing, describeCheck, repairs, type DrawingFaultKind } from './canvas-check.js';
import { applyCanvasOps, type NewLayer } from './canvas-ops.js';
import { createDesignBoard, type DesignBoard, type DesignDevice } from './design-model.js';

const AT = '2026-12-28T00:00:00.000Z';
const draw = (layers: readonly NewLayer[], frame: { fill?: string; gradient?: { from: string; to: string; angle: number }; device?: DesignDevice } = {}): DesignBoard =>
  applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT, frames: [] }), [{ op: 'add-frame', id: 'f', title: 'Phone', device: 'mobile', width: 390, height: 844, ...frame, layers }], AT).board;
const found = (board: DesignBoard): [DrawingFaultKind, string][] => checkDrawing(board, 'f').faults.map((f) => [f.kind, f.layer]);
const mended = (board: DesignBoard): DesignBoard => applyCanvasOps(board, repairs(board, checkDrawing(board, 'f').faults), AT).board;
const word = (id: string, more: Partial<NewLayer> = {}): NewLayer => ({ id, text: '안녕하세요', at: { x: 24, y: 100, w: 200, h: 30 }, style: { color: '#111111', font: 'Pretendard Regular 16' }, ...more });

test('a good screen has nothing to repair', () => {
  const board = draw([word('title'), { id: 'go', kind: 'button', text: '시작', at: { x: 24, y: 200, w: 342, h: 48 }, style: { fill: '#1d2751', color: '#ffffff', font: 'Pretendard SemiBold 16' } }]);
  expect(checkDrawing(board, 'f')).toEqual({ frame: 'f', faults: [], unmeasured: 0 });
});

test('words are measured against what lies under them: the card, not the screen; a half-clear layer counts with what is behind it', () => {
  const card = (fill: string, opacity?: number): NewLayer => ({ id: 'card', kind: 'container', at: { x: 10, y: 80, w: 300, h: 100 }, style: { fill, ...(opacity ? { opacity } : {}) } });
  const pale = word('w', { style: { color: '#ffffff', font: 'Pretendard Regular 16' } });
  expect(found(draw([pale]))).toEqual([['contrast', 'w']]);
  expect(found(draw([card('#1d2751'), pale]))).toEqual([]);
  expect(found(draw([card('#1d2751', 0.3), pale]))).toEqual([['contrast', 'w']]);
  expect(found(draw([pale], { gradient: { from: '#111111', to: '#ffffff', angle: 180 } }))).toEqual([['contrast', 'w']]); // the lighter end counts
});

test('large words need less contrast', () => {
  const grey = (font: string) => found(draw([word('w', { at: { x: 24, y: 100, w: 340, h: 50 }, style: { color: '#8a8a8a', font } })]));
  expect(grey('Pretendard Regular 16')).toEqual([['contrast', 'w']]);
  expect(grey('Pretendard Bold 28')).toEqual([]);
});

test('the repair of weak words keeps their hue, a button keeps its colour and gets words that can be read', () => {
  const board = draw([word('w', { style: { color: '#7aa7ff', font: 'Pretendard Regular 16' } }), { id: 'go', kind: 'button', text: '시작', at: { x: 24, y: 200, w: 342, h: 48 }, style: { fill: '#6ea8fe', color: '#ffffff' } }]);
  expect(found(board)).toEqual([['contrast', 'w'], ['contrast', 'go']]);
  const good = mended(board), [w, go] = good.frames[0]!.layers;
  expect(checkDrawing(good, 'f').faults).toEqual([]);
  const [r, , b] = [1, 3, 5].map((i) => parseInt(w!.style!.color!.slice(i, i + 2), 16)) as [number, number, number];
  expect(b).toBeGreaterThan(r);
  expect(go!.style).toMatchObject({ fill: '#6ea8fe', color: '#171717' });
});

test('too small to press, too small to read, too long for its place: found and repaired', () => {
  const board = draw([{ id: 'x', kind: 'button', text: '×', at: { x: 300, y: 20, w: 24, h: 24 }, style: { fill: '#1d2751', color: '#ffffff' } }, word('tiny', { style: { color: '#111111', font: 'Pretendard Regular 9' } }),
    word('long', { text: '이 문장은 정해 둔 상자보다 훨씬 길어서 여러 줄이 됩니다 그래서 아래로 넘칩니다', at: { x: 24, y: 300, w: 160, h: 24 } })]);
  expect(found(board).map(([kind]) => kind).sort()).toEqual(['small-target', 'small-words', 'too-long']);
  expect(checkDrawing(mended(board), 'f').faults).toEqual([]);
  expect(found(draw([{ id: 'x', kind: 'button', text: '×', at: { x: 300, y: 20, w: 28, h: 28 }, style: { fill: '#1d2751', color: '#ffffff', font: 'Pretendard Regular 12' } }], { device: 'web' }))).toEqual([]); // a mouse needs less
});

test('a round button that grows stays round', () => {
  const board = draw([{ id: 'x', kind: 'button', text: '+', at: { x: 300, y: 20, w: 28, h: 28 }, style: { fill: '#1d2751', color: '#ffffff', radius: 14 } }]);
  expect(mended(board).frames[0]!.layers[0]).toMatchObject({ at: { x: 292, y: 20, w: 44, h: 44 }, style: { radius: 22 } });
});

test('hidden under another layer or on other words: found; a wide empty text box is not', () => {
  const photoless: NewLayer = { id: 'top', name: '상자', kind: 'container', at: { x: 0, y: 90, w: 390, h: 60 }, style: { fill: '#eeeeee' } };
  const board = draw([word('w'), photoless]);
  expect(found(board)).toEqual([['covered', 'w']]);
  expect(found(mended(board))).toEqual([]);
  expect(found(draw([word('a'), word('b', { at: { x: 30, y: 104, w: 200, h: 30 } })]))).toEqual([['overlap', 'b']]);
  expect(found(draw([word('a', { at: { x: 24, y: 100, w: 340, h: 30 } }), word('b', { at: { x: 200, y: 100, w: 160, h: 30 } })]))).toEqual([]);
});

test('off the side it comes in, off the foot the screen grows', () => {
  const board = draw([word('side', { at: { x: 360, y: 100, w: 100, h: 30 } }), word('foot', { at: { x: 24, y: 900, w: 200, h: 30 } })]);
  expect(found(board)).toEqual([['off-screen', 'side'], ['off-screen', 'foot']]);
  const good = mended(board);
  expect(checkDrawing(good, 'f').faults).toEqual([]);
  expect(good.frames[0]!.height).toBe(900 + 24 + 24); // the line and the room under it
});

test('words on a photo or inside something turned are counted, not called good; hidden layers are left alone; a locked one is not repaired', () => {
  const photo: NewLayer = { id: 'photo', kind: 'container', svg: '<svg viewBox="0 0 10 10"><path d="M0 0H10V10H0Z" fill="#ffffff"/></svg>', at: { x: 0, y: 80, w: 390, h: 100 } };
  expect(checkDrawing(draw([photo, word('w', { style: { color: '#ffffff' } })]), 'f')).toEqual({ frame: 'f', faults: [], unmeasured: 1 });
  expect(checkDrawing(draw([word('w', { at: { x: 24, y: 100, w: 200, h: 30, rotate: 20 }, style: { color: '#ffffff' } })]), 'f').unmeasured).toBe(1);
  const pale = draw([word('w', { style: { color: '#ffffff' } })]);
  expect(checkDrawing(applyCanvasOps(pale, [{ op: 'set-layer', frame: 'f', layer: 'w', hidden: true }], AT).board, 'f').faults).toEqual([]);
  expect(checkDrawing(applyCanvasOps(pale, [{ op: 'set-layer', frame: 'f', layer: 'w', locked: true }], AT).board, 'f').faults[0]!.fix).toBeUndefined();
});

test('a layer inside a group is measured where it stands on the screen', () => {
  const board = draw([{ id: 'card', kind: 'container', at: { x: 300, y: 700, w: 80, h: 200 }, style: { fill: '#ffffff' }, children: [word('in', { at: { x: 60, y: 20, w: 100, h: 30 } })] }]);
  expect(found(board)).toEqual([['off-screen', 'in']]);
  expect(describeCheck(board, [checkDrawing(board, 'f')])).toContain('leaves the screen');
});

test('one colour becomes one colour wherever it was too weak: the dark the drawing already writes in, and the brand stays', () => {
  const buy = (id: string, x: number): NewLayer => ({ id, kind: 'button', text: '+', at: { x, y: 200, w: 44, h: 44 }, style: { fill: '#e0843a', color: '#ffffff', radius: 22, font: 'Pretendard Bold 16' } });
  const board = draw([word('title', { style: { color: '#3b2a1a', font: 'Pretendard Bold 28' } }), buy('a', 24), buy('b', 100), { ...buy('order', 24), text: '예약하기', at: { x: 24, y: 760, w: 342, h: 52 }, style: { fill: '#f0a868', color: '#ffffff', font: 'Pretendard SemiBold 16' } }]);
  const good = mended(board).frames[0]!.layers.slice(1);
  expect(good.map((l) => [l.style!.fill, l.style!.color])).toEqual([['#e0843a', '#3b2a1a'], ['#e0843a', '#3b2a1a'], ['#f0a868', '#3b2a1a']]);
});

const shop = (price: string, room: number): DesignBoard => draw([{ id: 'card', kind: 'container', at: { x: 24, y: 356, w: room, h: 190 }, style: { fill: '#ffffff' }, children: [word('price', { text: price, at: { x: 14, y: 148, w: 90, h: 24 }, style: { color: '#111111', font: 'Pretendard Regular 13' } }),
  { id: 'add', kind: 'button', text: '+', at: { x: room - 41, y: 146, w: 28, h: 28 }, style: { fill: '#1d2751', color: '#ffffff', radius: 14 } }] }]);
test('a button that grows keeps its side of the card and stays clear of the price; without room it is left to the person', () => {
  const add = (b: DesignBoard) => b.frames[0]!.layers[0]!.children![1]!;
  expect(add(mended(shop('3,200원', 163)))).toMatchObject({ at: { x: 106, w: 44, h: 44 }, style: { radius: 22 } });
  const tight = shop('3,200원', 110);
  expect(checkDrawing(tight, 'f').faults[0]!.fix).toBeUndefined();
  expect(repairs(tight, checkDrawing(tight, 'f').faults)).toEqual([]);
});

test('a repair never makes a new finding, and a button on the words of another thing is one', () => {
  expect(found(draw([word('w'), { id: 'go', kind: 'button', text: '', at: { x: 60, y: 100, w: 44, h: 44 }, style: { fill: '#1d2751' } }])).map(([kind]) => kind)).toEqual(['covered']);
  const board = draw([word('low', { style: { color: '#111111', font: 'Pretendard Regular 9' }, at: { x: 24, y: 100, w: 60, h: 14 } }), word('next', { at: { x: 88, y: 98, w: 100, h: 24 } })]);
  const was = found(board), is = found(mended(board));
  expect(is.filter(([kind, id]) => !was.some(([k, i]) => k === kind && i === id))).toEqual([]);
});
