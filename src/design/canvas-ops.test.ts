import { expect, test } from 'bun:test';
import { createDesignBoard } from './design-model.js';
import { applyCanvasOps, describeBoard, framePlaces, pageOf, svgToShape } from './canvas-ops.js';
import { lintDataElBoard } from './data-el-lint.js';
import { partWords } from './wireframe-kit.js';
import { frameSvg, isFreeFrame, wrapText } from './free-canvas.js';
import { moveQuadCorner, quadMatrix3d } from './perspective-quad.js';

const AT = '2026-12-28T00:00:00.000Z';
const empty = () => createDesignBoard({ id: 'icon', projectId: 'p', title: 'App icon', updatedAt: AT });
const SVG = '<svg viewBox="0 0 10 20"><defs><linearGradient id="g"><stop offset="0" stop-color="#ff8a5f"/><stop offset="1" stop-color="#e95047"/></linearGradient></defs><path d="M0 0L10 0L10 20Z" fill="url(#g)"/></svg>';

test('the read-back keeps long and multiline layer text intact', () => {
  const board = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'f', title: 'F', layers: [{ id: 'v', name: 'Value', text: '1234567890123456789012345678901234567890123456789012345678901234567890\nsecond line' }] }], AT).board;
  expect(describeBoard(board)).toContain('«1234567890123456789012345678901234567890123456789012345678901234567890\nsecond line»');
});

test('drafts stand side by side, one is copied, changed and picked', () => {
  const one = applyCanvasOps(empty(), [{ op: 'add-frame', title: '첫 번째', width: 512, height: 512, gradient: { from: '#3d5bd0', to: '#141c42', angle: 180 }, layers: [{ id: 'blade', name: 'Blade', svg: SVG, at: { x: 100, y: 100, w: 100 } }] }], AT);
  const id = one.made[0]!;
  expect(one.board.frames[0]!.layers[0]!.at).toEqual({ x: 100, y: 100, w: 100, h: 200 });
  const two = applyCanvasOps(one.board, [{ op: 'copy-frame', frame: id, title: '두 번째' }], AT), copy = two.made[0]!;
  expect(framePlaces(two.board).map((p) => p.x)).toEqual([0, 592]); // 출처: 내부 문서 `ELANOUS-DESIGN` §3 frames 80 px apart
  const blade = two.board.frames[1]!.layers[0]!.id;
  expect(blade).not.toBe('blade');
  const three = applyCanvasOps(two.board, [{ op: 'set-layer', frame: copy, layer: blade, style: { fill: '#ffffff', opacity: 0.5 }, at: { x: 0 } }, { op: 'pick-frame', frame: copy }], AT).board;
  expect(three.frames.map((f) => f.picked === true)).toEqual([false, true]);
  expect(frameSvg(three, three.frames[1]!)).toContain('opacity="0.5"');
  expect(frameSvg(three, three.frames[0]!)).toContain('fill="#ff8a5f"');
  expect(describeBoard(three)).toContain('PICKED');
});

test('layers are ordered, hidden, moved into a group and taken out', () => {
  let b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'f', title: 'F', layers: [{ id: 'a', text: 'A' }, { id: 'b', kind: 'button', text: 'B' }, { id: 'c', kind: 'container', style: { fill: '#eeeeee' } }] }], AT).board;
  const names = () => b.frames[0]!.layers.map((l) => l.id).join('');
  b = applyCanvasOps(b, [{ op: 'order-layer', frame: 'f', layer: 'a', to: 'front' }], AT).board; expect(names()).toBe('bca');
  b = applyCanvasOps(b, [{ op: 'order-layer', frame: 'f', layer: 'a', to: 'backward' }], AT).board; expect(names()).toBe('bac');
  b = applyCanvasOps(b, [{ op: 'add-layer', frame: 'f', parent: 'c', layer: { id: 'd', text: 'inside' } }, { op: 'set-layer', frame: 'f', layer: 'a', hidden: true }], AT).board;
  expect(frameSvg(b, b.frames[0]!)).toContain('inside');
  expect(frameSvg(b, b.frames[0]!)).not.toContain('>A<');
  b = applyCanvasOps(b, [{ op: 'remove-layer', frame: 'f', layer: 'd' }, { op: 'set-layer', frame: 'f', layer: 'c', style: { fill: null } }], AT).board;
  expect(b.frames[0]!.layers.find((l) => l.id === 'c')).toMatchObject({ children: [] });
  expect(b.frames[0]!.layers.find((l) => l.id === 'c')!.style).toBeUndefined();
});

test('a wrong step changes nothing and says why; a drawing brings no script, link or style', () => {
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'f', title: 'F' }], AT).board;
  expect(() => applyCanvasOps(b, [{ op: 'set-layer', frame: 'f', layer: 'no', text: 'x' }], AT)).toThrow('There is no layer no in f');
  expect(() => applyCanvasOps(b, [{ op: 'add-layer', frame: 'f', layer: { text: 'x', style: { fill: 'url(javascript:1)' } } }], AT)).toThrow('HEX');
  expect(() => applyCanvasOps(b, [{ op: 'add-frame', id: 'f', title: 'again' }], AT)).toThrow('taken');
  expect(() => svgToShape('<svg viewBox="0 0 1 1"><path d="M0 0" transform="scale(2)"/></svg>')).toThrow('flattened');
  expect(JSON.stringify(svgToShape('<svg viewBox="0 0 1 1"><script>x()</script><path onclick="x()" style="y" d="M0 0L1 1"/></svg>'))).toBe('{"viewBox":[0,0,1,1],"paths":[{"d":"M0 0L1 1","fill":"#000000"}]}');
  const nasty = applyCanvasOps(b, [{ op: 'add-layer', frame: 'f', layer: { text: '<img src=x onerror=1>&"' } }], AT).board;
  expect(frameSvg(nasty, nasty.frames[0]!)).not.toContain('<img');
});

test('one call takes a frame or a layer out and puts a new one in under the same name; a name still in use is refused', () => {
  const b = applyCanvasOps(empty(), [
    { op: 'add-frame', id: 'days', title: 'Days', layers: [{ id: 'days-1', text: 'old', children: [{ id: 'days-2', text: 'old inside' }] }] },
    { op: 'add-frame', id: 'other', title: 'Other', layers: [{ id: 'kept', text: 'kept' }] }], AT).board;
  const next = applyCanvasOps(b, [{ op: 'remove-frame', frame: 'days' }, { op: 'add-frame', id: 'days', title: 'Days', layers: [{ id: 'days-1', text: 'new' }, { id: 'days-2', text: 'new too' }] }], AT).board;
  expect(next.frames.map((f) => f.id)).toEqual(['other', 'days']);
  expect(next.frames[1]!.layers.map((l) => l.text)).toEqual(['new', 'new too']);
  const swapped = applyCanvasOps(next, [{ op: 'remove-layer', frame: 'other', layer: 'kept' }, { op: 'add-layer', frame: 'other', layer: { id: 'kept', text: 'changed' } }], AT).board;
  expect(swapped.frames[0]!.layers.map((l) => [l.id, l.text])).toEqual([['kept', 'changed']]);
  expect(() => applyCanvasOps(b, [{ op: 'remove-frame', frame: 'days' }, { op: 'add-frame', id: 'kept', title: 'Taken' }], AT)).toThrow('The name kept is taken');
  expect(() => applyCanvasOps(b, [{ op: 'add-frame', id: 'days', title: 'Too early' }, { op: 'remove-frame', frame: 'days' }], AT)).toThrow('The name days is taken');
  expect(() => applyCanvasOps(b, [{ op: 'remove-frame', frame: 'days' }, { op: 'add-frame', id: 'x', title: 'X', layers: [{ id: 'same', text: 'a' }, { id: 'same', text: 'b' }] }], AT)).toThrow('The name same is taken');
});

test('a board whose layers stood in a column keeps every one of them when a free layer or a ground colour comes', () => {
  const old = createDesignBoard({ id: 'old', projectId: 'p', title: 'Old', updatedAt: AT, frames: [{ id: 'f', title: 'F', stepId: null, device: 'web', width: 400, height: 600,
    layers: [{ id: 'h', name: 'Head', kind: 'text', tokenRefs: {}, text: 'Welcome' }, { id: 'c', name: 'Card', kind: 'container', tokenRefs: {}, children: [{ id: 'k', name: 'Go', kind: 'button', tokenRefs: {}, text: 'Go on' }] }] }] });
  expect(isFreeFrame(old.frames[0]!)).toBe(false);
  for (const op of [{ op: 'add-layer', frame: 'f', layer: { text: 'New' } }, { op: 'set-frame', frame: 'f', fill: '#ffeeee' }, { op: 'set-layer', frame: 'f', layer: 'k', at: { x: 40 } }] as const) {
    const next = applyCanvasOps(old, [op], AT).board, drawn = frameSvg(next, next.frames[0]!);
    expect(drawn).toContain('Welcome'); expect(drawn).toContain('Go on');
    expect(next.frames[0]!.layers[1]!.at!.y).toBe(next.frames[0]!.layers[0]!.at!.h); // the card still stands under the heading
  }
  // a colour of one layer alone leaves the column a column
  expect(isFreeFrame(applyCanvasOps(old, [{ op: 'set-layer', frame: 'f', layer: 'h', style: { color: '#111111' } }], AT).board.frames[0]!)).toBe(false);
});

test('a drawing that comes with its colours keeps them when a fill is said beside it', () => {
  const svg = "<svg viewBox='0 0 10 10'><path d='M0 0 L5 0 L5 5 Z' fill='#e9434f'/><path d='M5 5 L9 5 L9 9 Z' fill='#f4f6fa'/></svg>";
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'f', title: 'F', layers: [{ id: 'a', svg, style: { fill: '#101b3b', opacity: 0.9 } }] }], AT).board;
  expect(b.frames[0]!.layers[0]!.style).toEqual({ opacity: 0.9 });
  expect(frameSvg(b, b.frames[0]!).toLowerCase()).toContain('#e9434f');
});

test('a name asked for a copy is kept or refused, never changed', () => {
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'f', title: 'F', layers: [{ id: 'a', text: 'A' }] }], AT).board;
  const next = applyCanvasOps(b, [{ op: 'copy-layer', frame: 'f', layer: 'a', id: 'twin' }, { op: 'set-layer', frame: 'f', layer: 'twin', text: 'B' }], AT);
  expect(next.made).toEqual(['twin']);
  expect(() => applyCanvasOps(next.board, [{ op: 'copy-layer', frame: 'f', layer: 'a', id: 'twin' }], AT)).toThrow('taken');
});

test('text breaks where it no longer fits, Korean letters count as wide ones', () => {
  expect(wrapText('하나의 창으로 세상을 창조하는 앱', 100, 20)).toEqual(['하나의', '창으로', '세상을', '창조하는 앱']);
  expect(wrapText('one\ntwo', 500, 20)).toEqual(['one', 'two']); // 출처: 내부 문서 `ELANOUS-DESIGN` §3
  expect(isFreeFrame({ id: 'x', title: 'x', stepId: null, device: 'web', width: 1, height: 1, layers: [{ id: 'l', name: 'l', kind: 'text', tokenRefs: {} }] })).toBe(false);
});

test('parts, groups and copies on a laptop screen can be saved', () => {
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'w', title: 'Web', device: 'desktop', width: 1440, height: 900 }, { op: 'add-part', frame: 'w', part: 'top-bar' }, { op: 'add-part', frame: 'w', part: 'card-grid' }, { op: 'add-part', frame: 'w', part: 'input-form' },
    { op: 'copy-frame', frame: 'w', id: 'w2' }], AT).board;
  expect(lintDataElBoard(b)).toEqual([]);
  // a name once given stays
  const names = JSON.stringify(b.frames).match(/design\.layer\.\d+/gu);
  expect(JSON.stringify(applyCanvasOps(b, [{ op: 'set-layer', frame: 'w', layer: b.frames[0]!.layers[0]!.id, at: { x: 3 } }], AT).board.frames).match(/design\.layer\.\d+/gu)).toEqual(names);
});

test('shadow, blur, text styles, image fit/corners and stroke icons render in SVG', () => {
  const b = applyCanvasOps(empty(), [{
    op: 'add-frame',
    id: 'f',
    title: 'F',
    layers: [
      { id: 'card', kind: 'container', at: { x: 10, y: 10, w: 200, h: 100 }, style: { fill: '#ffffff', radius: 16, shadow: { x: 0, y: 8, blur: 16, colour: '#0f172a' }, blur: 4 } },
      { id: 'txt', kind: 'text', text: 'Hello', at: { x: 20, y: 20, w: 160, h: 40 }, style: { color: '#111111', lineHeight: 28, letterSpacing: 2, italic: true } },
      { id: 'ico', shape: { viewBox: [0, 0, 24, 24], paths: [{ d: 'M2 12 L22 12', fill: 'none', stroke: '#111111', strokeWidth: 2 }] }, at: { x: 20, y: 70, w: 24, h: 24 }, style: { fill: '#2563eb' } },
    ],
  }], AT).board;
  const svg = frameSvg(b, b.frames[0]!);
  expect(svg).toContain('feDropShadow');
  expect(svg).toContain('feGaussianBlur');
  expect(svg).toContain('font-style="italic"');
  expect(svg).toContain('letter-spacing="2"');
  expect(svg).toContain('stroke="#2563eb"');
  expect(svg).toContain('fill="none"');
});

test('frames stand on pages, a page taken out keeps its frames, and a document has its own name', () => {
  let b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'a', title: 'A' }, { op: 'add-page', id: 'two', title: 'Two' }, { op: 'add-frame', id: 'b', title: 'B', page: 'two' }], AT).board;
  expect(b.frames.map((f) => pageOf(b, f))).toEqual(['default', 'two']);
  expect(b.frames[1]!.at).toEqual({ x: 0, y: 0 }); // a new page begins at its own corner
  b = applyCanvasOps(b, [{ op: 'copy-frame', frame: 'b', id: 'c' }, { op: 'set-page', page: 'two', order: 0 }], AT).board;
  expect(b.frames.map((f) => pageOf(b, f))).toEqual(['default', 'two', 'two']);
  b = applyCanvasOps(b, [{ op: 'remove-page', page: 'default' }, { op: 'set-board', title: 'Shop' }], AT).board;
  expect([b.title, b.frames.map((f) => pageOf(b, f)), b.pages!.length]).toEqual(['Shop', ['two', 'two', 'two'], 1]);
  expect(() => applyCanvasOps(b, [{ op: 'remove-page', page: 'two' }], AT)).toThrow('one page');
  expect(applyCanvasOps(empty(), [{ op: 'add-frame', id: 'a', title: 'A' }], AT).board.pages).toBeUndefined(); // an older reader still opens a document of one page
});

test('tabs and a footer stand at the foot of the screen', () => {
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'p', title: 'P', width: 390, height: 844 }, { op: 'add-part', frame: 'p', part: 'top-bar' }, { op: 'add-part', frame: 'p', part: 'bottom-tabs' }], AT).board;
  const tabs = b.frames[0]!.layers[1]!.at!;
  expect(tabs.y + tabs.h).toBe(844); // 출처: 내부 문서 `ELANOUS-DESIGN` §13
});

test('one blade becomes a ring of exact turns, each blade a layer of its own', () => {
  const start = empty();
  const one = applyCanvasOps(start, [{ op: 'add-frame', id: 'a', title: 'A', width: 1024, height: 1024, layers: [
    { id: 'mark', name: 'Blade', at: { x: 212, y: 212, w: 600, h: 600 }, svg: "<svg viewBox='0 0 200 200'><path d='M100 90 C90 60 90 30 100 10 C120 30 120 60 100 90 Z' fill='#000000'/></svg>", ring: { count: 3, colours: ['#e95047', '#5bc0eb'] } }] }], AT).board;
  const group = one.frames.find((f) => f.id === 'a')!.layers[0]!;
  expect(group.children!.map((c) => [c.name, c.at!.rotate ?? 0, c.style!.fill])).toEqual([['Blade 1', 0, '#e95047'], ['Blade 2', 120, '#5bc0eb'], ['Blade 3', 240, '#5bc0eb']]); // 출처: 내부 문서 `ELANOUS-DESIGN` §3
  const big = applyCanvasOps(one, [{ op: 'set-layer', frame: 'a', layer: 'mark', at: { w: 300, h: 300 } }], AT).board;
  expect(big.frames.find((f) => f.id === 'a')!.layers[0]!.children![1]!.at).toEqual({ x: 0, y: 0, w: 300, h: 300, rotate: 120 }); // 출처: 내부 문서 `ELANOUS-DESIGN` §3
  expect(() => applyCanvasOps(one, [{ op: 'add-layer', frame: 'a', layer: { svg: "<svg viewBox='0 0 200 100'><path d='M0 0 L10 10 Z' fill='#000000'/></svg>", ring: { count: 3 } } }], AT)).toThrow('square'); // 출처: 내부 문서 `ELANOUS-DESIGN` §3
});

test('a new frame stands beside the first one, and a new layer under the last one', () => {
  const start = empty();
  const next = applyCanvasOps(start, [{ op: 'add-frame', id: 'b', title: 'B' }, { op: 'add-layer', frame: 'b', layer: { id: 'box', kind: 'container' } }, { op: 'add-layer', frame: 'b', layer: { id: 'words', text: '글자' } }], AT).board;
  expect(new Set(framePlaces(next).map((p) => p.y)).size).toBe(1);
  const [box, words] = next.frames.find((f) => f.id === 'b')!.layers;
  expect(words!.at!.y).toBeGreaterThanOrEqual(box!.at!.y + box!.at!.h);
  expect(words!.at!.w).toBeLessThan(400); // 출처: #60585 the 400 wide box of this test
});

test('a part takes the real words of the product, and what comes after the tabs stands above them', () => {
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'p', title: 'P', width: 390, height: 844 }, { op: 'add-part', frame: 'p', part: 'bottom-tabs' }, { op: 'add-part', frame: 'p', part: 'big-heading', words: ['오늘의 빵', '', '아침에 구웠습니다'] }], AT).board;
  const [tabs, heading] = b.frames[0]!.layers;
  expect(heading!.children!.map((c) => c.text)).toEqual(['오늘의 빵', partWords('big-heading')[1]!, '아침에 구웠습니다']);
  expect(heading!.at!.y + heading!.at!.h).toBeLessThan(tabs!.at!.y);
});

test('a copy of a wireframe is dressed in one step and the wireframe stays grey', () => {
  const colours = { ground: '#fffbf5', card: '#ffffff', soft: '#f3e2cf', accent: '#7b3a20', onAccent: '#fffbf5', text: '#33211a' };
  const b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'w', title: 'W', width: 390, height: 844 }, { op: 'add-part', frame: 'w', part: 'top-bar' }, { op: 'add-part', frame: 'w', part: 'card-grid' },
    { op: 'copy-frame', frame: 'w', id: 'real' }, { op: 'dress-frame', frame: 'real', colours, shadow: '#7b3a20' }], AT).board;
  const [wire, real] = b.frames.map((f) => JSON.stringify(f));
  expect(wire).toContain('#2563eb'); expect(wire).not.toContain('#7b3a20');
  expect(real).toContain('#7b3a20'); expect(real).not.toContain('#2563eb'); expect(real).toContain('"shadow"');
  expect(() => applyCanvasOps(b, [{ op: 'dress-frame', frame: 'real', colours: { accent: 'url(x)' } }], AT)).toThrow('Not a colour');
});

test('a pasted layer keeps its links to the theme; one this board does not have is left out', () => {
  const b = { ...createDesignBoard({ id: 'links', projectId: 'p', title: 'links', updatedAt: AT }), themeTokens: { brand: '#3d5bd0' } };
  const { board } = applyCanvasOps(b, [{ op: 'add-frame', id: 'f', title: 'f', layers: [] }, { op: 'add-layer', frame: 'f', layer: { id: 'card', tokenRefs: { fill: 'brand' }, children: [{ id: 'in', tokenRefs: { fill: 'elsewhere', color: 'brand' } }] } }], AT);
  const card = board.frames[0]!.layers[0]!;
  expect([card.tokenRefs, card.children![0]!.tokenRefs]).toEqual([{ fill: 'brand' }, { color: 'brand' }]);
});

test('a note on a layer or a whole screen is written, shown to the assistant while it is open, finished and taken away', () => {
  let b = applyCanvasOps(empty(), [{ op: 'add-frame', id: 'f', title: 'F', layers: [{ id: 'a', text: 'A' }] }], AT).board;
  expect(b.layerNotes).toBeUndefined();
  const made = applyCanvasOps(b, [{ op: 'add-note', frame: 'f', layer: 'a', text: ' bigger ' }, { op: 'add-note', frame: 'f', text: 'calmer' }], AT); b = made.board;
  expect(made.made).toEqual(['note-1', 'note-2']);
  expect(b.layerNotes).toEqual([{ id: 'note-1', frameId: 'f', layerId: 'a', text: 'bigger', status: 'open' }, { id: 'note-2', frameId: 'f', layerId: 'f', text: 'calmer', status: 'open' }]);
  expect(describeBoard(b)).toContain('! note note-1 on a in f: bigger\n! note note-2 on f: calmer');
  b = applyCanvasOps(b, [{ op: 'set-note', note: 'note-1', done: true }], AT).board;
  expect(describeBoard(b)).not.toContain('bigger');
  b = applyCanvasOps(b, [{ op: 'set-note', note: 'note-1', done: false, text: 'smaller' }, { op: 'remove-note', note: 'note-2' }], AT).board;
  expect(b.layerNotes).toEqual([{ id: 'note-1', frameId: 'f', layerId: 'a', text: 'smaller', status: 'open' }]);
  expect(applyCanvasOps(b, [{ op: 'remove-layer', frame: 'f', layer: 'a' }], AT).board.layerNotes).toHaveLength(1); // undo brings the layer back to its note
  for (const bad of [{ op: 'add-note', frame: 'f', layer: 'gone', text: 'x' }, { op: 'add-note', frame: 'f', text: '  ' }, { op: 'set-note', note: 'gone', done: true }, { op: 'remove-note', note: 'gone' }] as const) expect(() => applyCanvasOps(b, [bad], AT)).toThrow();
});

test('four-corner perspective logo keeps corners and blend across ops and refuses crossing or collinear quads', () => {
  const q = [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 90 }, { x: 10, y: 90 }] as const;
  expect(quadMatrix3d(100, 80, q)).toContain('matrix3d(');
  expect(moveQuadCorner(q, 1, { x: 0, y: 100 })).toEqual(q);
  expect(moveQuadCorner(q, 1, { x: 10, y: 50 })).toEqual(q);
  const start = applyCanvasOps(empty(), [{
    op: 'add-frame', id: 'f', title: 'F', width: 300, height: 200,
    layers: [{ id: 'logo', kind: 'image', imageSrc: 'data:image/png;base64,iVBORw0KGgo=', at: { x: 10, y: 10, w: 100, h: 80 }, style: { corners: [...q], blend: 'multiply', opacity: 0.75 } }],
  }], AT).board;
  const moved = applyCanvasOps(start, [{
    op: 'set-layer', frame: 'f', layer: 'logo',
    style: { corners: [{ x: 10, y: 10 }, { x: 140, y: 25 }, { x: 110, y: 90 }, { x: 10, y: 90 }] },
  }], AT).board;
  const logo = moved.frames[0]!.layers[0]!;
  expect(logo.style?.corners?.[1]).toEqual({ x: 140, y: 25 });
  expect(logo.style?.blend).toBe('multiply');
  expect(logo.style?.opacity).toBe(0.75);
  expect(() => applyCanvasOps(moved, [{
    op: 'set-layer', frame: 'f', layer: 'logo',
    style: { corners: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }] },
  }], AT)).toThrow('quadrilateral');
});
