// The hand of the AI on an open drawing: it draws, can be stopped at any moment, and its whole part is ONE step back.
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { flushSync } from 'react-dom';
import type { Lib } from '@/lib/design/excalidraw-package';
import { applyDrawingOps, type DrawingOp, type DrawingThing, type DrawingTools } from '../../../../../src/design/docs/excalidraw-ops';
import { arrowNow, changedNow, halfDrawn, handAt, partOf, putOver } from './play';

export type Board = Pick<ExcalidrawImperativeAPI, 'getSceneElementsIncludingDeleted' | 'getAppState' | 'updateScene'>;
export interface Played { readonly drawn: number; readonly changed: number; readonly refused: number; readonly stopped: boolean; /** Takes the AI's part back, whatever the person drew since. False: nothing of it is there. */ readonly undo: () => boolean }

const PEN = 'elanous-pen', NAME = '엘라누스';
const PER_THING_MS = 420, LETTER_MS = 28, WORDS_MOST_MS = 700, ALL_MOST_MS = 14_000; // not-policy: as fast as a quick hand; a large drawing is drawn faster

const things = (board: Board): readonly DrawingThing[] => board.getSceneElementsIncludingDeleted() as unknown as readonly DrawingThing[];

export async function drawByHand(board: Board, lib: Lib, ops: readonly DrawingOp[], tools: DrawingTools, signal: AbortSignal, show: (fresh: readonly DrawingThing[]) => void = () => {}, frame: () => Promise<number> = () => new Promise((done) => { requestAnimationFrame(done); })): Promise<Played> {
  // The package changes its things in place: what was there is kept as copies.
  const start = things(board).map((one) => ({ ...one })), change = applyDrawingOps(start, ops, tools), part = partOf(start, change), planned = new Map(change.elements.map((one) => [one.id, one]));
  const { NEVER, IMMEDIATELY } = lib.CaptureUpdateAction;
  const put = (elements: readonly DrawingThing[], captureUpdate: typeof NEVER | typeof IMMEDIATELY) => board.updateScene({ elements: elements as never, captureUpdate });
  const pen = (at?: { x: number; y: number }) => {
    const others = new Map(board.getAppState().collaborators) as Map<string, object>;
    if (at) others.set(PEN, { id: PEN, username: NAME, pointer: { ...at, tool: 'pointer' }, button: 'down' }); else others.delete(PEN);
    board.updateScene({ collaborators: others as never });
  };
  const time = (one: DrawingThing) => (one.type === 'text' ? Math.min(WORDS_MOST_MS, [...String(one.text ?? '')].length * LETTER_MS) : PER_THING_MS);
  const all = part.made.flat().reduce((sum, one) => sum + time(one), 0), fast = Math.max(1, all / ALL_MOST_MS);
  const drawn: string[] = [];
  show(part.made.flat());
  try {
    draw: for (const group of part.made) for (const planOf of group) {
      if (signal.aborted && planOf === group[0]) break draw; // a box that is there keeps its word
      const by = new Map(things(board).map((one) => [one.id, one]));
      const holder = typeof planOf.containerId === 'string' ? by.get(planOf.containerId) : undefined;
      if (typeof planOf.containerId === 'string' && (!holder || holder.isDeleted === true)) continue;
      const one = planOf.type === 'arrow' ? arrowNow(planOf, planned, by) : planOf;
      if (!one) continue;
      const long = time(one) / fast, began = await frame();
      drawn.push(one.id);
      for (let share = 0; share < 1;) {
        share = signal.aborted ? 1 : Math.min(1, ((await frame()) - began) / long);
        const own = things(board).find((thing) => thing.id === one.id);
        if (own?.isDeleted === true) break; // the person took it away while it was drawn
        put(putOver(things(board), [halfDrawn(one, share)]), NEVER);
        pen(handAt(one, share));
      }
    }
  } finally { pen(); }

  const now = things(board), mine = new Set(drawn);
  // Stopped on the way: the things of the person keep their place, but they learn the arrows that are there.
  const own = signal.aborted ? changedNow(part.changed.map((one) => ({ was: { ...one.was, version: -1 }, now: one.now })), now) : changedNow(part.changed, now);
  const last = putOver(now, own), before = new Map(now.map((one) => [one.id, { ...one }])), touched = new Set(own.map((one) => one.id));
  // For «one step back» the drawing is put as it was without the AI's part, and then with all of it: one entry, and nothing is seen of it.
  const without = now.map((one) => (mine.has(one.id) ? bumped({ ...one, isDeleted: true }) : one));
  if (mine.size || touched.size) { flushSync(() => put(without, NEVER)); flushSync(() => put(last.map((one) => (mine.has(one.id) ? bumped(bumped(one)) : one)), IMMEDIATELY)); }
  const after = new Map(things(board).map((one) => [one.id, { version: one.version, gone: one.isDeleted === true }]));
  let gone = false;
  return {
    refused: change.refused.length, changed: touched.size, drawn: drawn.filter((id) => after.get(id)?.gone === false).length, stopped: signal.aborted,
    undo: () => {
      if (gone) return false;
      gone = true;
      const there = things(board), back = there.flatMap((one): DrawingThing[] => {
        if (mine.has(one.id)) return one.isDeleted === true ? [] : [{ ...one, isDeleted: true }];
        const was = before.get(one.id);
        if (!was || !touched.has(one.id)) return [];
        if (one.version === after.get(one.id)?.version) return [was];
        const bound = Array.isArray(one.boundElements) ? (one.boundElements as { id: string }[]).filter((b) => !mine.has(b.id)) : one.boundElements;
        return [{ ...one, boundElements: bound }];
      });
      if (!back.length) return false;
      put(putOver(there, back), IMMEDIATELY);
      return true;
    },
  };
}
/** The package sees a change only by a new version. */
const bumped = (one: DrawingThing): DrawingThing => ({ ...one, version: Number(one.version) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) });
