/**
 * DESIGN-COMPONENTS-FOLLOW — one original, many copies. A layer with `main` is the original; a copy of it says so in `of`, and so does every
 * layer inside the copy. When a step changes the original, each copy takes the same change, except where it is different already: the words, the
 * colour or the size a person gave to that copy stay. Nothing has to be noted down for that: old original, new original and copy are compared.
 */
import type { DesignFrame, DesignLayer } from './design-model.js';

type Frames = readonly DesignFrame[];
const PASSES = 4; // not-policy: a component inside a component inside a component
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const each = (layers: readonly DesignLayer[], see: (l: DesignLayer) => void): void => { for (const l of layers) { see(l); each(l.children ?? [], see); } };
const index = (frames: Frames): Map<string, DesignLayer> => { const all = new Map<string, DesignLayer>(); for (const f of frames) each(f.layers, (l) => all.set(l.id, l)); return all; };

/** A copy with names of its own. A copy of an original, and everything in it, stays tied to it. */
export function copyLayer(name: (from: string) => string, layer: DesignLayer, tied = false): DesignLayer {
  const { main, of, children, ...rest } = layer, tie = tied || main === true, from = tie ? layer.id : of;
  return { ...rest, id: name(layer.id), ...(from !== undefined ? { of: from } : {}), ...(children ? { children: children.map((c) => copyLayer(name, c, tie)) } : {}) };
}

/** The originals of a document with the frame each stands on and how many copies it has. */
export function mainsOf(frames: Frames): readonly { readonly layer: DesignLayer; readonly frame: string; readonly copies: number }[] {
  const out: { layer: DesignLayer; frame: string; copies: number }[] = [], times = new Map<string, number>();
  for (const f of frames) each(f.layers, (l) => { if (l.main) out.push({ layer: l, frame: f.id, copies: 0 }); if (l.of !== undefined) times.set(l.of, (times.get(l.of) ?? 0) + 1); });
  return out.map((one) => ({ ...one, copies: times.get(one.layer.id) ?? 0 }));
}

const WHOLE = ['name', 'kind', 'text', 'imageSrc', 'imageData', 'shape', 'hidden', 'measured', 'tokenRefs'] as const;
const SIDES = ['x', 'y', 'w', 'h', 'rotate'] as const;
/** The value of a copy: the new one of the original when the copy had the old one and did not change in the same moment. */
const take = <T,>(was: T, now: T, mineWas: T, mine: T): T => (same(was, now) || !same(mineWas, mine) || !same(mine, was) ? mine : now);

function follow(name: (from: string) => string, was: DesignLayer, now: DesignLayer, mineWas: DesignLayer | undefined, mine: DesignLayer, root: boolean): DesignLayer {
  if (same(was, now)) return mine;
  const before = mineWas ?? mine, out: Record<string, unknown> = { ...mine };
  const put = (into: Record<string, unknown>, key: string, value: unknown): void => { if (value === undefined) delete into[key]; else into[key] = value; };
  for (const key of WHOLE) put(out, key, take<unknown>(was[key], now[key], before[key], mine[key]));
  const style: Record<string, unknown> = { ...mine.style }, value = (l: DesignLayer, key: string): unknown => (l.style as Record<string, unknown> | undefined)?.[key];
  for (const key of new Set([...Object.keys(was.style ?? {}), ...Object.keys(now.style ?? {})])) put(style, key, take(value(was, key), value(now, key), value(before, key), value(mine, key)));
  put(out, 'style', Object.keys(style).length ? style : undefined);
  if (mine.at) { // where a copy stands is its own; what lies inside goes along
    const at: Record<string, unknown> = { ...mine.at };
    for (const key of root ? (['w', 'h'] as const) : SIDES) put(at, key, take(was.at?.[key], now.at?.[key], before.at?.[key], mine.at[key]));
    out.at = at;
  }
  const old = was.children ?? [], next = now.children ?? [], own = mine.children ?? [], oldIds = old.map((c) => c.id);
  const inner = (c: DesignLayer, to: DesignLayer): DesignLayer => { const from = old.find((o) => o.id === to.id); return from ? follow(name, from, to, before.children?.find((b) => b.id === c.id), c, false) : c; };
  let children: readonly DesignLayer[];
  if (same(oldIds, next.map((c) => c.id))) children = own.map((c) => { const to = next.find((n) => n.id === c.of); return to ? inner(c, to) : c; });
  else {
    const kept = next.flatMap((to) => { const c = own.find((o) => o.of === to.id); return c ? [inner(c, to)] : oldIds.includes(to.id) ? [] : [copyLayer(name, to, true)]; }); // one the copy threw out stays out
    children = [...kept, ...own.filter((c) => c.of === undefined || (!oldIds.includes(c.of) && !next.some((n) => n.id === c.of)))];
  }
  if (children.length || mine.children) out.children = children;
  return out as unknown as DesignLayer;
}

/** The copies take what changed in their originals; `name` gives a name nobody has. */
export function followMains(before: Frames, after: Frames, name: (from: string) => string): Frames {
  let was = index(before), frames = after;
  for (let pass = 0; pass < PASSES; pass += 1) {
    const now = index(frames), old = was, changed = new Map([...now].filter(([id, l]) => l.main && old.has(id) && !same(old.get(id), l)));
    if (changed.size === 0) break;
    const walk = (layers: readonly DesignLayer[], inside: readonly string[]): readonly DesignLayer[] => layers.map((l) => {
      const within = l.main ? [...inside, l.id] : inside, children = l.children && walk(l.children, within);
      const mine = children && children.some((c, i) => c !== l.children![i]) ? { ...l, children } : l, to = l.of !== undefined && !inside.includes(l.of) ? changed.get(l.of) : undefined;
      return to ? follow(name, old.get(to.id)!, to, old.get(l.id), mine, true) : mine;
    });
    frames = frames.map((f) => { const layers = walk(f.layers, []); return layers.some((l, i) => l !== f.layers[i]) ? { ...f, layers } : f; });
    was = now;
  }
  return untied(frames);
}

/** A tie that leads nowhere (the original is gone, or the layer was taken out of its copy) is taken off; the layer stays as it is drawn. */
function untied(frames: Frames): Frames {
  const mains = new Map<string, Set<string>>();
  for (const { layer } of mainsOf(frames)) { const ids = new Set<string>(); each([layer], (l) => ids.add(l.id)); mains.set(layer.id, ids); }
  const walk = (layers: readonly DesignLayer[], open: readonly Set<string>[]): readonly DesignLayer[] => layers.map((l) => {
    const root = l.of !== undefined ? mains.get(l.of) : undefined, holds = l.of === undefined || root !== undefined || open.some((ids) => ids.has(l.of!));
    const children = l.children && walk(l.children, root ? [...open, root] : open), moved = children && children.some((c, i) => c !== l.children![i]);
    if (holds) return moved ? { ...l, children } : l;
    const { of: _of, ...free } = l;
    return { ...free, ...(children ? { children } : {}) };
  });
  return frames.map((f) => { const layers = walk(f.layers, []); return layers.some((l, i) => l !== f.layers[i]) ? { ...f, layers } : f; });
}

/** A copy as its original is now; its name and the place where it stands stay. */
export function likeMain(name: (from: string) => string, mine: DesignLayer, main: DesignLayer): DesignLayer {
  const fresh = copyLayer(name, main);
  return { ...fresh, id: mine.id, ...(fresh.at && mine.at ? { at: { ...fresh.at, x: mine.at.x, y: mine.at.y, ...(mine.at.rotate !== undefined ? { rotate: mine.at.rotate } : {}) } } : {}) };
}
