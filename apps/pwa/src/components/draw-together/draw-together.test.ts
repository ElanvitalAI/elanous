import { describe, expect, test } from 'bun:test';
import { applyDrawingOps, type DrawingOp, type DrawingThing } from '../../../../../src/design/docs/excalidraw-ops';
import { keepFontsHere } from '@/lib/design/excalidraw-package';
import { drawByHand, type Board } from './hand';
import { byAi, halfDrawn, partOf } from './play';

const LOOK = { angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', groupIds: [], frameId: null, boundElements: null, isDeleted: false, locked: false, version: 1, versionNonce: 1, updated: 1 };
const mine = (): DrawingThing[] => [{ ...LOOK, id: 'lb', type: 'rectangle', x: 0, y: 0, width: 160, height: 80 }, { ...LOOK, id: 'note', type: 'rectangle', x: 0, y: 400, width: 160, height: 80 }];
const STEPS: DrawingOp[] = [{ op: 'add-box', id: 's1', label: '서버', beside: 'lb', side: 'right' }, { op: 'add-arrow', id: 'a1', from: 'lb', to: 's1' }];

/** The package as far as the hand uses it: things changed in place, and a list of what one step back takes away. */
function board(start: DrawingThing[]) {
  let list = start, snapshot = JSON.stringify(start), collaborators = new Map<string, unknown>();
  const back: string[] = [], pens: number[] = [];
  const api = {
    getSceneElementsIncludingDeleted: () => list, getAppState: () => ({ collaborators }),
    updateScene: (next: { elements?: DrawingThing[]; collaborators?: Map<string, unknown>; captureUpdate?: string }) => {
      if (next.collaborators) { collaborators = next.collaborators; pens.push(collaborators.size); }
      if (!next.elements) return;
      const was = new Map(list.map((one) => [one.id, one.version]));
      if (next.elements.some((one) => was.get(one.id) === one.version && !!one.isDeleted !== !!list.find((own) => own.id === one.id)?.isDeleted)) throw new Error('the package does not see this change');
      list = next.elements;
      if (next.captureUpdate === 'IMMEDIATELY') back.push(snapshot);
      snapshot = JSON.stringify(list);
    },
  };
  return { api: api as unknown as Board, back, pens, now: () => list, there: () => list.filter((one) => one.isDeleted !== true).map((one) => one.id), by: (id: string) => list.find((one) => one.id === id)! };
}
const lib = { CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY', EVENTUALLY: 'EVENTUALLY' } } as never;
const clock = (step: number, each?: (turn: number) => void) => { let now = 0, turn = 0; return async () => { now += step; each?.(turn++); return now; }; };
const go = (own: ReturnType<typeof board>, frame: () => Promise<number>, stop = new AbortController()) => drawByHand(own.api, lib, STEPS, {}, stop.signal, () => {}, frame);

test('the order of the hand: a box, its word, then the arrow; the things of the person are apart', () => {
  const start = mine(), part = partOf(start, applyDrawingOps(start, STEPS));
  expect(part.made.map((group) => group.map((one) => one.type))).toEqual([['rectangle', 'text'], ['arrow']]);
  expect(part.made.flat().every(byAi)).toBe(true); expect(part.changed.map((one) => one.was.id)).toEqual(['lb']);
});
test('half drawn: a word by letters, a line along its points', () => {
  expect(halfDrawn({ ...LOOK, id: 't', type: 'text', text: '로드밸런서' } as DrawingThing, 0.4).text).toBe('로드');
  expect(halfDrawn({ ...LOOK, id: 'a', type: 'arrow', points: [[0, 0], [100, 0], [100, 100]] } as DrawingThing, 0.75).points).toEqual([[0, 0], [100, 0], [100, 50]]);
});

describe('the hand on an open drawing', () => {
  test('all of it is there, bound, and is one step back', async () => {
    const own = board(mine()), before = JSON.stringify(own.now()), done = await go(own, clock(60));
    expect([done.drawn, done.stopped, own.there().length]).toEqual([3, false, 5]);
    expect((own.by('lb').boundElements as { id: string }[]).map((one) => one.id)).toEqual([own.now().find((one) => one.type === 'arrow')!.id]);
    expect(own.back.length).toBe(1);
    const back = (JSON.parse(own.back[0]!) as DrawingThing[]).filter((one) => !one.isDeleted);
    expect(JSON.stringify(back)).toBe(before);
    expect(own.pens.at(-1)).toBe(0); expect(own.pens.includes(1)).toBe(true);
  });
  test('what the person draws, moves and takes away meanwhile stays', async () => {
    const own = board(mine());
    const done = await go(own, clock(60, (turn) => {
      if (turn === 2) { const lb = own.by('lb') as { x: number; version: number }; lb.x = 40; lb.version++; }
      if (turn === 3) own.api.updateScene({ elements: [...own.now(), { ...LOOK, id: 'stroke', type: 'freedraw', x: 5, y: 5, width: 9, height: 9, points: [[0, 0], [9, 9]] }] as never, captureUpdate: 'IMMEDIATELY' as never });
    }));
    expect(own.by('lb').x).toBe(40); expect(own.there()).toContain('stroke');
    expect((own.by('lb').boundElements as unknown[]).length).toBe(1);
    expect(done.undo()).toBe(true); expect(own.there()).toEqual(['lb', 'note', 'stroke']); expect(own.by('lb').x).toBe(40); expect(own.by('lb').boundElements ?? []).toEqual([]);
    expect(done.undo()).toBe(false);
  });
  test('stopped: what is drawn stays whole, nothing more comes, no pen is left', async () => {
    const own = board(mine()), stop = new AbortController();
    const done = await go(own, clock(60, (turn) => { if (turn === 3) stop.abort(); }), stop);
    expect(done.stopped).toBe(true); expect(own.there().length).toBe(4); expect(own.now().some((one) => one.type === 'arrow')).toBe(false);
    expect(own.now().at(-1)!.text).toBe('서버'); expect(own.pens.at(-1)).toBe(0); expect(own.back.length).toBe(1);
    done.undo(); expect(own.there()).toEqual(['lb', 'note']);
  });
  test('an arrow to a box that is gone is left out', async () => {
    const own = board(mine());
    await go(own, clock(60, (turn) => { if (turn === 4) (own.by('lb') as { isDeleted: boolean }).isDeleted = true; }));
    expect(own.now().some((one) => one.type === 'arrow')).toBe(false); expect(own.there()).not.toContain('lb');
  });
});

test('no letter of a drawing is fetched from outside', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { FontFace: class { constructor(readonly family: string, readonly source: string) {} } } });
  try {
    keepFontsHere('url(/k.woff2)');
    const source = (family: string, given: string) => (new window.FontFace(family, given) as unknown as { source: string }).source;
    expect(source('Xiaolai', "url(/x.woff2) format('woff2'), url(https://esm.sh/x.woff2) format('woff2')")).toBe('url(/k.woff2)');
    expect(source('Nunito', "url(/n.woff2) format('woff2'), url(https://esm.sh/n.woff2) format('woff2')")).toBe("url(/n.woff2) format('woff2')");
    expect(source('Own', 'url(/o.woff2)')).toBe('url(/o.woff2)');
  } finally { if (before) Object.defineProperty(globalThis, 'window', before); else Reflect.deleteProperty(globalThis, 'window'); }
});
