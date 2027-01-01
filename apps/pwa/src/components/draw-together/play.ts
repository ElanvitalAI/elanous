// The AI's part of a drawing, put in one thing after another as if by a hand, while the person goes on drawing. Only its own things are touched;
// what the person moved or took away in the meantime stays as the person left it.
import type { DrawingChange, DrawingThing } from '../../../../../src/design/docs/excalidraw-ops';

export const BY_AI = 'elanous';
type Point = readonly [number, number];
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const pointsOf = (one: DrawingThing): readonly Point[] => (Array.isArray(one.points) ? one.points as Point[] : []);
const versionOf = (one: DrawingThing): number => num(one.version);
export const byAi = (one: DrawingThing): boolean => (one.customData as { by?: unknown } | undefined)?.by === BY_AI;

export interface DrawingPart {
  /** What is drawn, in its order: a thing and the word that belongs to it. */
  readonly made: readonly (readonly DrawingThing[])[];
  /** Things of the person that the steps moved, named, bound or took away. */
  readonly changed: readonly { readonly was: DrawingThing; readonly now: DrawingThing | null }[];
}

/** What the steps give, taken apart into the order it is drawn in. */
export function partOf(before: readonly DrawingThing[], change: DrawingChange): DrawingPart {
  const was = new Map(before.map((one) => [one.id, one])), now = new Map(change.elements.map((one) => [one.id, one]));
  const signed = (one: DrawingThing): DrawingThing => ({ ...one, customData: { ...(one.customData as object | undefined), by: BY_AI } });
  const fresh = change.elements.filter((one) => !was.has(one.id)), drawn = new Set<string>(), made: DrawingThing[][] = [];
  const words = (id: string) => fresh.filter((one) => one.type === 'text' && one.containerId === id);
  for (const id of [...change.made.map(([, own]) => own), ...fresh.filter((one) => !one.containerId).map((one) => one.id), ...fresh.map((one) => one.id)]) {
    const own = now.get(id);
    if (!own || was.has(id) || drawn.has(id)) continue;
    const group = [own, ...words(id)];
    for (const one of group) drawn.add(one.id);
    made.push(group.map(signed));
  }
  const changed = before.flatMap((one) => { const next = now.get(one.id) ?? null; return next === one || (one.isDeleted === true && !next) ? [] : [{ was: one, now: next }]; });
  return { made, changed };
}

/** A thing half drawn: a box opens from its corner, a line runs along its points, a word is written letter by letter. `share` is 0 to 1. */
export function halfDrawn(one: DrawingThing, share: number): DrawingThing {
  if (share >= 1) return one;
  const part = Math.max(0.02, share);
  if (one.type === 'text') {
    const all = [...String(one.text ?? '')], text = all.slice(0, Math.max(1, Math.round(all.length * part))).join('');
    return { ...one, text, originalText: text, containerId: null };
  }
  const points = pointsOf(one);
  if (points.length > 1) {
    const last = part * (points.length - 1), whole = Math.floor(last), rest = last - whole, a = points[whole]!, b = points[whole + 1] ?? a;
    const run: Point[] = [...points.slice(0, whole + 1), [a[0] + (b[0] - a[0]) * rest, a[1] + (b[1] - a[1]) * rest]];
    return { ...one, points: run, startBinding: null, endBinding: null, endArrowhead: null, ...(Array.isArray(one.pressures) ? { pressures: (one.pressures as number[]).slice(0, run.length) } : {}),
      width: Math.max(...run.map((p) => p[0])) - Math.min(...run.map((p) => p[0])), height: Math.max(...run.map((p) => p[1])) - Math.min(...run.map((p) => p[1])) };
  }
  return { ...one, width: num(one.width) * part, height: num(one.height) * part };
}

/** Where the hand is while a thing is drawn. */
export function handAt(one: DrawingThing, share: number): { x: number; y: number } {
  const x = num(one.x), y = num(one.y), points = pointsOf(halfDrawn(one, share)), end = points.at(-1);
  if (end) return { x: x + end[0], y: y + end[1] };
  return one.type === 'text' ? { x: x + num(one.width) * share, y: y + num(one.height) } : { x: x + num(one.width) * share, y: y + num(one.height) * share };
}

/** An arrow follows a box that the person moved after it was planned. Nothing when one of its boxes is gone. */
export function arrowNow(arrow: DrawingThing, planned: ReadonlyMap<string, DrawingThing>, there: ReadonlyMap<string, DrawingThing>): DrawingThing | null {
  const points = pointsOf(arrow);
  if (points.length < 2) return arrow;
  const shift = (end: unknown): Point | null => {
    const id = (end as { elementId?: string } | null | undefined)?.elementId;
    if (!id) return [0, 0];
    const now = there.get(id), then = planned.get(id);
    if (!now || now.isDeleted === true) return null;
    return then ? [num(now.x) + num(now.width) / 2 - num(then.x) - num(then.width) / 2, num(now.y) + num(now.height) / 2 - num(then.y) - num(then.height) / 2] : [0, 0];
  };
  const start = shift(arrow.startBinding), end = shift(arrow.endBinding);
  if (!start || !end) return null;
  if (!start[0] && !start[1] && !end[0] && !end[1]) return arrow;
  const last = points.length - 1, moved = points.map((p, i): Point => { const far = i / last; return [p[0] + (end[0] - start[0]) * far, p[1] + (end[1] - start[1]) * far]; });
  return { ...arrow, x: num(arrow.x) + start[0], y: num(arrow.y) + start[1], points: moved };
}

const bump = (one: DrawingThing, over: DrawingThing | undefined): DrawingThing => ({ ...one, version: Math.max(versionOf(one), over ? versionOf(over) : 0) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) });
/** The things of `next` over what is there, by their names; everything else stays the very same. */
export function putOver(there: readonly DrawingThing[], next: readonly DrawingThing[]): DrawingThing[] {
  const over = new Map(next.map((one) => [one.id, one])), known = new Set(there.map((one) => one.id));
  return [...there.map((one) => { const now = over.get(one.id); return now ? bump(now, one) : one; }), ...next.filter((one) => !known.has(one.id)).map((one) => bump(one, undefined))];
}

/** The person's own things after the steps: only those nobody touched since. A binding is learned also by a thing that was moved. */
export function changedNow(changed: DrawingPart['changed'], there: readonly DrawingThing[]): DrawingThing[] {
  const by = new Map(there.map((one) => [one.id, one]));
  return changed.flatMap(({ was, now }) => {
    const own = by.get(was.id);
    if (!own || own.isDeleted === true) return [];
    if (versionOf(own) === versionOf(was)) return [now ?? { ...own, isDeleted: true }];
    const bound = now && Array.isArray(now.boundElements) ? (now.boundElements as { id: string }[]).filter((one) => by.has(one.id) && by.get(one.id)!.isDeleted !== true) : [];
    const have = Array.isArray(own.boundElements) ? own.boundElements as { id: string }[] : [], more = bound.filter((one) => !have.some((h) => h.id === one.id));
    return more.length ? [{ ...own, boundElements: [...have, ...more] }] : [];
  });
}
