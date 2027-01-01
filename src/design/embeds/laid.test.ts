// DESIGN-LOGO-ON-A-PHOTO — a picture on a surface, over the real board door and real files.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../nexus/api/design-boards.js';
import { applyCanvasOps, cornersOf, describeBoard } from '../canvas-ops.js';
import { createDesignBoard, isDesignImageSrc, validateDesignBoard, type DesignBoard, type DesignLayer } from '../design-model.js';
import { createDesignStore } from '../design-store.js';
import { embedOf } from './embed-ref.js';
import { isOld, laidOf, layLayer, originalOf, pngSize, surfaceOf, takeOff, withoutOriginal } from './laid.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const AT = '2027-01-01T00:00:00.000Z', PNG = 'data:image/png;base64,';
const png = async (w: number, h: number, colour = '#cc2222'): Promise<string> => PNG + (await sharp({ create: { width: w, height: h, channels: 4, background: colour } }).png().toBuffer()).toString('base64');
const c = (...n: number[]) => [0, 2, 4, 6].map((i) => ({ x: n[i]!, y: n[i + 1]! })) as never;
const SIGN = c(40, 30, 160, 50, 150, 120, 45, 130);

async function desk() {
  const root = mkdtempSync(join(tmpdir(), 'design-laid-')); roots.push(root);
  const store = createDesignStore({ projectRoot: root }), mark = await png(60, 30);
  store.saveBoard(applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT }), [{ op: 'add-frame', id: 'f', title: 'F', width: 200, height: 160, layers: [
    { id: 'photo', kind: 'image', imageSrc: await png(200, 160, '#808080'), at: { x: 0, y: 0, w: 200, h: 160 } }, { id: 'mark', kind: 'image', imageSrc: mark, at: { x: 70, y: 65, w: 60, h: 30 } }] }], AT).board);
  const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }), now: () => AT };
  const say = async (body: unknown) => { const r = await handleDesignBoards(new Request('http://x/v1/design/boards/b', { method: 'POST', body: JSON.stringify(body) }), '/v1/design/boards/b', deps); return { status: r.status, body: await r.json() as { board: DesignBoard; why?: string } }; };
  const look = async (extra: Partial<DesignBoardsRouteDeps> = {}) => (await (await handleDesignBoards(new Request('http://x/v1/design/boards/b'), '/v1/design/boards/b', { ...deps, ...extra })).json() as { board: DesignBoard }).board;
  return { store, mark, say, look, ops: (...ops: unknown[]) => say({ action: 'canvas-ops', ops }) };
}
const find = (layers: readonly DesignLayer[], id: string): DesignLayer | undefined => { for (const l of layers) { const f = l.id === id ? l : l.children && find(l.children, id); if (f) return f; } return undefined; };
const layerOf = (board: DesignBoard, id = 'mark'): DesignLayer => find(board.frames.flatMap((f) => f.layers), id)!;
const fresh = (l: DesignLayer): boolean => { const laid = laidOf(l); return laid !== null && !isOld(l, laid); };

test('the original is kept to the letter beside the finished picture, in a field every reader opens', async () => {
  const d = await desk(), made = await d.ops({ op: 'lay-on', frame: 'f', layer: 'mark', corners: SIGN, printed: true }), l = layerOf(made.body.board);
  expect([made.status, l.kind, l.at]).toEqual([200, 'image', { x: 40, y: 30, w: 120, h: 100 }]);
  expect(originalOf(l.imageData!)).toBe(d.mark);
  expect([isDesignImageSrc(l.imageData), isDesignImageSrc(l.imageSrc), embedOf(l)]).toEqual([true, true, null]);
  expect(pngSize(l.imageSrc!)).toEqual({ w: 240, h: 200 }); // twice as sharp as its place
  const inside = await sharp(Buffer.from(l.imageData!.split(',')[1]!, 'base64')).png().toBuffer({ resolveWithObject: true }); // our words do not disturb another program
  expect([inside.info.width, inside.info.height]).toEqual([60, 30]);
  expect(laidOf(l)).toMatchObject({ w: 120, h: 100, fit: 'inside', size: 1, printed: true }); // source: #66328
  cornersOf(made.body.board.frames[0]!, 'mark')!.forEach((p, i) => { expect(p.x).toBeCloseTo((SIGN as { x: number }[])[i]!.x, 2); expect(p.y).toBeCloseTo((SIGN as { y: number }[])[i]!.y, 2); });
  expect(validateDesignBoard(JSON.parse(JSON.stringify(d.store.loadBoard('b')))).ok).toBe(true);
});

test('another size, a step back and a step forward: the finished picture always belongs to the layer', async () => {
  const d = await desk();
  await d.ops({ op: 'lay-on', frame: 'f', layer: 'mark', corners: SIGN });
  const narrow = layerOf((await d.ops({ op: 'set-layer', frame: 'f', layer: 'mark', at: { w: 60 } })).body.board);
  expect([fresh(narrow), pngSize(narrow.imageSrc!).w]).toEqual([true, 120]);
  for (const [action, w] of [['undo', 120], ['redo', 60], ['undo', 120]] as const) { const l = layerOf((await d.say({ action })).body.board); expect([action, l.at!.w, fresh(l)]).toEqual([action, w, true]); }
  const flat = layerOf((await d.say({ action: 'undo' })).body.board); // no step of its own stood between
  expect([flat.imageSrc === d.mark, flat.imageData]).toEqual([true, undefined]);
});

test('a copy, a group and a new place of the group take the surface along; the corners are said where the frame has them', async () => {
  const d = await desk();
  await d.ops({ op: 'lay-on', frame: 'f', layer: 'mark', corners: SIGN });
  const copied = (await d.ops({ op: 'copy-layer', frame: 'f', layer: 'mark', id: 'two', at: { x: 50, y: 30 } })).body.board;
  expect([fresh(layerOf(copied, 'two')), cornersOf(copied.frames[0]!, 'two')![0]!.x]).toEqual([true, 50]);
  await d.ops({ op: 'group-layers', frame: 'f', layers: ['photo', 'mark'], id: 'both' });
  const moved = (await d.ops({ op: 'set-layer', frame: 'f', layer: 'both', at: { x: 10, y: 5 } })).body.board;
  expect(cornersOf(moved.frames[0]!, 'mark')![0]!.x).toBeCloseTo(50, 2);
  const again = (await d.ops({ op: 'lay-on', frame: 'f', layer: 'mark', corners: c(20, 20, 120, 20, 120, 80, 20, 80) })).body.board; // in the frame, though it lies in a group
  expect([layerOf(again).at!.x, cornersOf(again.frames[0]!, 'mark')![0]]).toEqual([10, { x: 20, y: 20 }]);
  expect(describeBoard(again)).toContain('picture on a surface');
});

test('what was turned stays where it was when it is laid on a surface', async () => {
  const l: DesignLayer = { id: 'm', name: 'm', kind: 'image', tokenRefs: {}, imageSrc: await png(60, 30), at: { x: 70, y: 65, w: 60, h: 30, rotate: 90 } }, on = layLayer(l, {}) as DesignLayer;
  expect([on.at!.w, on.at!.h, on.at!.rotate]).toEqual([30, 60, undefined]);
  expect(surfaceOf(laidOf(on)!, on.at!)[0]!.x).toBeCloseTo(115, 2); // the top left corner of a picture turned to the right is at the top right
});

test('only a picture, only a possible surface, only a size that can be seen', async () => {
  const d = await desk();
  await d.ops({ op: 'add-layer', frame: 'f', layer: { id: 'word', kind: 'text', text: 'hi' } });
  const before = JSON.stringify(d.store.loadBoard('b'));
  for (const [step, why] of [[{ layer: 'word', corners: SIGN }, /Only a picture/u], [{ layer: 'mark', corners: c(0, 0, 90, 90, 90, 0, 0, 90) }, /go round/u], [{ layer: 'mark', corners: 'all' }, /go round/u], [{ layer: 'mark', corners: [null, null, null, null] }, /go round/u], [{ layer: 'mark', size: 0 }, /between 0.05 and 1/u], [{ layer: 'mark', fit: 'cover' }, /`inside`/u]] as const) { // source: #66328
    const said = await d.ops({ op: 'lay-on', frame: 'f', ...step });
    expect([said.status === 200, why.test(said.body.why ?? '')]).toEqual([false, true]);
  }
  expect((await d.ops({ op: 'lay-off', frame: 'f', layer: 'mark' })).status).not.toBe(200);
  expect(JSON.stringify(d.store.loadBoard('b'))).toBe(before);
});

test('broken words in the picture are an ordinary picture', async () => {
  const on = layLayer({ id: 'm', name: 'm', kind: 'image', tokenRefs: {}, imageSrc: await png(60, 30), at: { x: 0, y: 0, w: 60, h: 30 } }, {}) as DesignLayer, data = on.imageData!;
  const other = (from: string, to: string): string => { const b = Buffer.from(data.split(',')[1]!, 'base64'), i = b.indexOf(from); expect(i).toBeGreaterThan(0); b.write(to, i, 'latin1'); return PNG + b.toString('base64'); }; // source: #66328
  expect(laidOf(on)).not.toBeNull();
  for (const bad of [other('"inside"', '"INSIDE"'), other('[0,0,1,0,1,1,0,1]', '[0,0,1,1,1,0,0,1]'), other('[0,0,1,0,1,1,0,1]', '[0,0,1,0,1,1,0,{]'), data.slice(0, 80), '']) expect(laidOf({ kind: 'image', imageData: bad })).toBeNull();
  expect(takeOff({ ...on, imageData: undefined } as DesignLayer)).toBe('This picture does not lie on a surface.');
});

test('a link that is only looked at shows the finished picture and never carries the original', async () => {
  const d = await desk();
  await d.ops({ op: 'lay-on', frame: 'f', layer: 'mark', corners: SIGN, printed: true });
  const home = layerOf(await d.look()), out = layerOf(await d.look({ embeds: false }));
  expect([out.imageSrc === home.imageSrc, laidOf(out)?.printed, out.imageData === withoutOriginal(home.imageData!)]).toEqual([true, true, true]);
  expect(originalOf(out.imageData!)).not.toBe(d.mark);
  expect(pngSize(out.imageData!)).toEqual({ w: 1, h: 1 });
});

test('valid legacy perspective and blend survive validation and a second read', () => {
  const board = applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT }), [{ op: 'add-frame', id: 'f', title: 'F', width: 100, height: 100, layers: [{ id: 'l', kind: 'container', at: { x: 0, y: 0, w: 10, h: 10 }, style: { opacity: 0.5 } }] }], AT).board;
  const corners = [{ x: 0, y: 0 }, { x: 10, y: 1 }, { x: 9, y: 10 }, { x: 1, y: 9 }] as const;
  const legacy = JSON.parse(JSON.stringify(board).replace('{"opacity":0.5}', JSON.stringify({ opacity: 0.5, corners, blend: 'screen' })));
  const first = validateDesignBoard(legacy);
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const second = validateDesignBoard(JSON.parse(JSON.stringify(first.board)));
  if (!second.ok) throw new Error('second board validation failed');
  expect(second.board.frames[0]!.layers[0]!.style).toEqual({ opacity: 0.5, corners, blend: 'screen' });
});

test('a board with invalid legacy corners still opens and keeps its valid blend', () => {
  const board = applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT }), [{ op: 'add-frame', id: 'f', title: 'F', width: 100, height: 100, layers: [{ id: 'l', kind: 'container', at: { x: 0, y: 0, w: 10, h: 10 }, style: { opacity: 0.5 } }] }], AT).board;
  const read = validateDesignBoard(JSON.parse(JSON.stringify(board).replace('{"opacity":0.5}', '{"opacity":0.5,"corners":[{"x":0,"y":0}],"blend":"multiply"}')));
  expect(read.ok && read.board.frames[0]!.layers[0]!.style).toEqual({ opacity: 0.5, blend: 'multiply' });
});
