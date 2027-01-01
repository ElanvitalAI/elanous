// DESIGN-DEVICE-FRAMES — a screen keeps its layout on another device, and several screens stand on one sheet.
import { expect, test } from 'bun:test';
import { applyCanvasOps, type NewLayer } from './canvas-ops.js';
import { asideSteps, bodyOf, DEVICE_SCREENS, deviceOf, drawnSvg, drawSheet, fitSteps, inDevice, isScreenName, screenName } from './device-frames.js';
import { createDesignBoard, type DesignBoard, type DesignLayer } from './design-model.js';

const AT = '2026-12-28T00:00:00.000Z';
const board = (...frames: readonly { id: string; width: number; height: number; layers?: readonly NewLayer[] }[]): DesignBoard =>
  applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT }), frames.map((f) => ({ op: 'add-frame', title: f.id, ...f, layers: f.layers ?? [{ id: `${f.id}-word`, text: f.id }] } as never)), AT).board;
const box = (id: string, x: number, y: number, w: number, h: number, more: Partial<NewLayer> = {}): NewLayer => ({ id, kind: 'container', at: { x, y, w, h }, style: { fill: '#eeeeee' }, ...more });
const find = (layers: readonly DesignLayer[], id: string): DesignLayer | undefined => layers.flatMap((l) => (l.id === id ? [l] : [find(l.children ?? [], id)])).find(Boolean);

test('a phone screen on a larger phone: full width stays full width, the right stays right, the bar stays at the foot', () => {
  const b = board({ id: 'f', width: 390, height: 844, layers: [box('ground', 0, 0, 390, 844), box('card', 24, 100, 342, 120, { children: [box('go', 298, 80, 28, 28), box('left', 16, 16, 60, 20)] }), box('close', 340, 20, 30, 30), box('dot', 185, 300, 20, 20), box('tabs', 0, 764, 390, 80)] });
  const next = applyCanvasOps(b, fitSteps(b.frames[0]!, { width: 440, height: 956 }), AT).board.frames[0]!;
  const at = (id: string) => { const { x, y, w, h } = find(next.layers, id)!.at!; return [x, y, w, h]; };
  expect([next.width, next.height]).toEqual([440, 956]);
  expect(at('ground')).toEqual([0, 0, 440, 956]);
  expect(at('card')).toEqual([24, 100, 392, 120]);
  expect([at('go'), at('left')]).toEqual([[348, 80, 28, 28], [16, 16, 60, 20]]);
  expect([at('close'), at('dot')]).toEqual([[390, 20, 30, 30], [210, 300, 20, 20]]);
  expect(at('tabs')).toEqual([0, 876, 440, 80]);
});

test('a name over its price stays with it when the row grows, and a sum at the right still goes to the right', () => {
  const row = box('row', 20, 100, 350, 116, { children: [box('picture', 12, 12, 92, 92), box('name', 116, 38, 150, 22), box('price', 116, 84, 100, 22), box('book', 262, 66, 76, 36), box('hint', 262, 20, 76, 18)] });
  const f = board({ id: 'f', width: 390, height: 844, layers: [row] }), wide = applyCanvasOps(f, fitSteps(f.frames[0]!, { width: 834, height: 1210 }), AT).board.frames[0]!;
  const x = (id: string) => find(wide.layers, id)!.at!.x;
  expect([x('picture'), x('name'), x('price'), x('book'), x('hint')]).toEqual([12, 116, 116, 706, 706]);
});

test('chips in a row stay together and words that begin at the left stay there; two buttons at the right go together', () => {
  const chips = [box('all', 24, 60, 66, 36), box('vinyasa', 98, 60, 78, 36), box('hatha', 184, 60, 62, 36), box('calm', 254, 60, 84, 36)];
  const f = board({ id: 'f', width: 390, height: 844, layers: [...chips, box('name', 100, 200, 220, 24), box('no', 230, 300, 60, 32), box('yes', 298, 300, 68, 32)] });
  const wide = applyCanvasOps(f, fitSteps(f.frames[0]!, { width: 834, height: 1210 }), AT).board.frames[0]!, x = (id: string) => find(wide.layers, id)!.at!.x;
  expect(['all', 'vinyasa', 'hatha', 'calm', 'name', 'no', 'yes'].map(x)).toEqual([24, 98, 184, 254, 100, 674, 742]);
});

test('a frame knows its device by its width, also when the page is longer than the screen', () => {
  expect(new Set(DEVICE_SCREENS.map((d) => d.id)).size).toBe(DEVICE_SCREENS.length);
  expect(deviceOf({ width: 402, height: 874 })?.id).toBe('iphone-pro');
  expect(deviceOf({ width: 1440, height: 2400 })?.id).toBe('desktop-1440');
  expect(deviceOf({ width: 1024, height: 1024 })).toBeUndefined();
  expect([bodyOf({ width: 375, height: 812 }), bodyOf({ width: 820, height: 1180 }), bodyOf({ width: 1024, height: 640 })]).toEqual(['phone', 'tablet', 'computer']);
});

test('the body of a phone adds its rim, and without it the picture is the frame', () => {
  const b = board({ id: 'f', width: 402, height: 874 }), f = b.frames[0]!;
  expect([inDevice(b, f, false).width, inDevice(b, f, true).width, inDevice(b, f, true).height]).toEqual([402, 426, 898]);
  expect(drawnSvg(inDevice(b, f, true))).toContain('clip-path="url(#f-screen)"');
});

test('a sheet holds every frame once with its name, in rows and none over another', () => {
  const b = board(...['a', 'b', 'c', 'd', 'e', 'g'].map((id) => ({ id, width: 402, height: 874 }))), sheet = drawSheet(b, b.frames, { body: true });
  const places = sheet.node.kids!.filter((k) => k.tag === 'svg').map((k) => ({ x: Number(k.attrs.x), y: Number(k.attrs.y), w: Number(k.attrs.width), h: Number(k.attrs.height) }));
  expect(places).toHaveLength(6);
  expect(places.every((p) => p.x >= 0 && p.y >= 0 && p.x + p.w <= sheet.width && p.y + p.h <= sheet.height)).toBe(true);
  expect(places.some((p, i) => places.some((q, k) => k > i && p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h))).toBe(false);
  expect(sheet.node.kids!.filter((k) => k.tag === 'text').map((k) => k.text)).toEqual(['a', 'b', 'c', 'd', 'e', 'g']);
});

test('two cards side by side grow together, five small icons only move apart', () => {
  const b = board({ id: 'f', width: 390, height: 844, layers: [box('one', 24, 100, 163, 190, { children: [box('add', 122, 146, 28, 28)] }), box('two', 203, 100, 163, 190), ...[0, 1, 2, 3, 4].map((i) => box(`i${i}`, 24 + i * 79.5, 700, 24, 24))] });
  const next = applyCanvasOps(b, fitSteps(b.frames[0]!, { width: 440, height: 844 }), AT).board.frames[0]!, at = (id: string) => { const a = find(next.layers, id)!.at!; return [a.x, a.w]; };
  expect([at('one'), at('two'), at('add')]).toEqual([[24, 188], [228, 188], [147, 28]]); // 16 between them, 24 at both sides, as before
  expect([at('i0'), at('i2'), at('i4')]).toEqual([[24, 24], [208, 24], [392, 24]]);
});

test('a screen is named after its device, with a number only when the name is taken', () => {
  expect([screenName('iPhone 17', []), screenName('iPhone 17', ['iPhone 17']), screenName('iPhone 17', ['iPhone 17', 'iPhone 17 2'])]).toEqual(['iPhone 17', 'iPhone 17 2', 'iPhone 17 3']);
  expect(['iPhone 17', 'iPhone 17 2', 'iPhone 17 Pro', 'Login'].map((title) => isScreenName(title, 'iPhone 17'))).toEqual([true, true, false, false]);
});

test('a frame that grows moves what stands beside and under it; one that fits, or stands elsewhere, stays', () => {
  const at = (id: string, x: number, y: number, w: number, h: number) => ({ id, x, y, w, h });
  const places = [at('a', 0, 0, 390, 844), at('b', 470, 0, 390, 844), at('c', 940, 0, 390, 844), at('under', 0, 924, 390, 844), at('far', 3000, 3000, 390, 844)];
  expect(asideSteps(places, 'a', { width: 834, height: 1210 })).toEqual([
    { op: 'set-frame', frame: 'b', at: { x: 914, y: 0 } }, { op: 'set-frame', frame: 'c', at: { x: 1384, y: 0 } }, { op: 'set-frame', frame: 'under', at: { x: 0, y: 1290 } },
  ]);
  expect(asideSteps(places, 'a', { width: 440, height: 844 })).toEqual([]); // still room beside it
  expect(asideSteps(places, 'b', { width: 360, height: 640 })).toEqual([]);
  expect(asideSteps(places, 'gone', { width: 834, height: 1210 })).toEqual([]);
});
