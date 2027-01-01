/**
 * DESIGN-PICK-SEVERAL — which layers a person means, and the steps that move, size, line up and spread them together. A layer inside a group
 * keeps its place in the group's own numbers; here everything is counted on the screen it is drawn on, so layers of different groups can be
 * lined up with each other. Only steps come out (canvas-ops.ts): one list, one undo.
 */
import type { CanvasOp } from './canvas-ops.js';
import type { DesignFrame, DesignLayer } from './design-model.js';

export interface Rect { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
/** A layer with its place on the frame; `box` is that place, `layer.at` stays the one inside its parent. */
export interface Placed { readonly id: string; readonly layer: DesignLayer; readonly box: Rect; /** The layers it lies in, outermost first. */ readonly inside: readonly string[] }
export type AlignHow = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

/** The way from the frame down to a layer, the layer last. */
export function wayTo(layers: readonly DesignLayer[], id: string): readonly DesignLayer[] {
  for (const layer of layers) {
    if (layer.id === id) return [layer];
    const inner = wayTo(layer.children ?? [], id);
    if (inner.length) return [layer, ...inner];
  }
  return [];
}

/**
 * What a press on `hit` picks. A first press takes the whole group; inside a group that is open already (one of its layers is chosen) the press
 * takes the layer beside it; `deeper` (a double press) goes one step in, `deepest` (⌘) takes the very layer under the pointer.
 */
export function pickAt(frame: DesignFrame, hit: string, chosen: readonly string[], how: 'plain' | 'deeper' | 'deepest' = 'plain'): string {
  const way = wayTo(frame.layers, hit);
  if (way.length === 0 || how === 'deepest') return hit;
  let level = 0;
  for (const id of chosen) {
    const at = way.findIndex((l) => l.id === id);
    if (at >= 0) { level = Math.max(level, how === 'deeper' ? at + 1 : at); continue; }
    const beside = wayTo(frame.layers, id).slice(0, -1); // the open group of the chosen layer
    let same = 0;
    while (same < beside.length && way[same]?.id === beside[same]!.id) same += 1;
    level = Math.max(level, same);
  }
  return way[Math.min(level, way.length - 1)]!.id;
}

/** Every layer that has a place, in the order it is painted. */
export function placed(frame: DesignFrame): readonly Placed[] {
  const out: Placed[] = [];
  const walk = (layers: readonly DesignLayer[], x: number, y: number, inside: readonly string[]): void => {
    for (const layer of layers) {
      if (!layer.at) continue;
      const box = { x: x + layer.at.x, y: y + layer.at.y, w: layer.at.w, h: layer.at.h };
      out.push({ id: layer.id, layer, box, inside });
      walk(layer.children ?? [], box.x, box.y, [...inside, layer.id]);
    }
  };
  walk(frame.layers, 0, 0, []);
  return out;
}

/** The chosen layers, without one that already goes along with a chosen group. */
export function outermost(frame: DesignFrame, ids: readonly string[]): readonly Placed[] {
  return placed(frame).filter((p) => ids.includes(p.id) && !p.inside.some((id) => ids.includes(id)));
}
/** Those of them a hand may change. */
const free = (frame: DesignFrame, ids: readonly string[]): readonly Placed[] => outermost(frame, ids).filter((p) => !p.layer.locked);

export function around(boxes: readonly Rect[]): Rect | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/** What a drawn rectangle touches: whole groups, shown and free ones. A ground that holds the whole rectangle is not meant. */
export function touchedBy(frame: DesignFrame, rect: Rect): readonly string[] {
  return frame.layers.filter((l) => {
    if (!l.at || l.hidden || l.locked) return false;
    const { x, y, w, h } = l.at;
    if (x <= rect.x && y <= rect.y && x + w >= rect.x + rect.w && y + h >= rect.y + rect.h) return false;
    return x < rect.x + rect.w && x + w > rect.x && y < rect.y + rect.h && y + h > rect.y;
  }).map((l) => l.id);
}

const step = (frame: DesignFrame, p: Placed, at: Partial<Rect>): CanvasOp => ({ op: 'set-layer', frame: frame.id, layer: p.id, at });
const near = (n: number): number => Math.round(n * 100) / 100;

export function moveSteps(frame: DesignFrame, ids: readonly string[], dx: number, dy: number): readonly CanvasOp[] {
  return dx === 0 && dy === 0 ? [] : free(frame, ids).map((p) => step(frame, p, { x: near(p.layer.at!.x + dx), y: near(p.layer.at!.y + dy) }));
}

/** The chosen layers grow with the box around them: from `was` to `is`. */
export function sizeSteps(frame: DesignFrame, ids: readonly string[], was: Rect, is: Rect): readonly CanvasOp[] {
  const sx = is.w / was.w, sy = is.h / was.h;
  return free(frame, ids).map((p) => {
    const x = is.x + (p.box.x - was.x) * sx, y = is.y + (p.box.y - was.y) * sy;
    return step(frame, p, { x: near(p.layer.at!.x + x - p.box.x), y: near(p.layer.at!.y + y - p.box.y), w: Math.max(1, near(p.box.w * sx)), h: Math.max(1, near(p.box.h * sy)) });
  });
}

/** Several line up with each other; one alone lines up with what it lies in (its group, or the screen). */
export function alignSteps(frame: DesignFrame, ids: readonly string[], how: AlignHow): readonly CanvasOp[] {
  const chosen = outermost(frame, ids), one = chosen.length === 1 ? chosen[0]! : null;
  const parent = one?.inside.length ? placed(frame).find((p) => p.id === one.inside.at(-1))!.box : { x: 0, y: 0, w: frame.width, h: frame.height };
  const box = one ? parent : around(chosen.map((p) => p.box));
  if (!box) return [];
  return chosen.filter((p) => !p.layer.locked).flatMap((p) => {
    const x = how === 'left' ? box.x : how === 'right' ? box.x + box.w - p.box.w : how === 'center' ? box.x + (box.w - p.box.w) / 2 : p.box.x;
    const y = how === 'top' ? box.y : how === 'bottom' ? box.y + box.h - p.box.h : how === 'middle' ? box.y + (box.h - p.box.h) / 2 : p.box.y;
    const at = { x: Math.round(p.layer.at!.x + x - p.box.x), y: Math.round(p.layer.at!.y + y - p.box.y) };
    return at.x === p.layer.at!.x && at.y === p.layer.at!.y ? [] : [step(frame, p, at)];
  });
}

const inRow = (frame: DesignFrame, ids: readonly string[], axis: 'x' | 'y'): readonly Placed[] => [...outermost(frame, ids)].sort((a, b) => a.box[axis] - b.box[axis]);

/** The room between neighbours, or null when it differs. */
export function gapOf(frame: DesignFrame, ids: readonly string[], axis: 'x' | 'y'): number | null {
  const row = inRow(frame, ids, axis), side = axis === 'x' ? 'w' : 'h';
  const gaps = row.slice(1).map((p, i) => Math.round(p.box[axis] - row[i]!.box[axis] - row[i]!.box[side]));
  return gaps.length && gaps.every((g) => g === gaps[0]) ? gaps[0]! : null;
}

/** The same room between all of them: with `gap` from the first one on, without it the first and the last stay. */
export function spreadSteps(frame: DesignFrame, ids: readonly string[], axis: 'x' | 'y', gap?: number): readonly CanvasOp[] {
  const row = inRow(frame, ids, axis), side = axis === 'x' ? 'w' : 'h';
  if (row.length < (gap === undefined ? 3 : 2)) return [];
  const first = row[0]!.box, last = row.at(-1)!.box, room = gap ?? (last[axis] + last[side] - first[axis] - row.reduce((sum, p) => sum + p.box[side], 0)) / (row.length - 1);
  let cursor = first[axis];
  return row.flatMap((p) => {
    const at = Math.round(p.layer.at![axis] + cursor - p.box[axis]);
    cursor += p.box[side] + room;
    return p.layer.locked || at === p.layer.at![axis] ? [] : [step(frame, p, { [axis]: at })];
  });
}

/** The one value all of them have, `undefined` when none has one, and `mixed` when they differ. */
export function shared<T>(layers: readonly DesignLayer[], read: (layer: DesignLayer) => T): { readonly value: T | undefined; readonly mixed: boolean } {
  const all = layers.map(read), first = all[0];
  return all.every((v) => JSON.stringify(v) === JSON.stringify(first)) ? { value: first, mixed: false } : { value: undefined, mixed: true };
}
