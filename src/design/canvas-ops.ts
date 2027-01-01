/**
 * DESIGN-FREE-CANVAS — the one set of steps that changes a design. The person's hand on the page, `eln design` in a terminal at headquarters
 * and the assistant in the chat all send these, so whichever of them speaks, the same board changes and one undo takes it back.
 */
import { DESIGN_DEVICE_SPECS, validateDesignBoard, type DesignBoard, type DesignDevice, type DesignFrame, type DesignLayer, type DesignLayerKind, type DesignLayerStyle } from './design-model.js';
import { isFreeFrame, isLongFigure, standFree, validShape, wordsWidth, wrapText, type DesignGradient, type DesignPlace, type DesignShape, type Lettering } from './free-canvas.js';
import { readColour } from './colour-kit.js';
import { copyLayer as copyOf, followMains, likeMain, mainsOf } from './design-parts.js';
import { openNotes, placeOf } from './drawing-notes.js';
import { isValidQuad } from './perspective-quad.js';
import { layLayer, laidOf, surfaceOf, takeOff, type Surface } from './embeds/laid.js';
import { EMBED_FOLDER, embedData, embedName, embedOf, embedSize, isEmbedKind, isEmbedPath, NO_STILL, type EmbedKind } from './embeds/embed-ref.js';
import { parseFontShorthand } from './layer-style-edit.js';
import { buildWireframePart, dressed, type FrameDress, withWords } from './wireframe-kit.js';

export interface NewLayer {
  readonly id?: string; readonly name?: string; readonly kind?: DesignLayerKind; readonly text?: string; readonly at?: Partial<DesignPlace>;
  readonly style?: DesignLayerStyle; readonly shape?: DesignShape; readonly svg?: string; readonly imageSrc?: string; readonly children?: readonly NewLayer[];
  /** Links to the colours and faces of the board's theme; one the board does not have is left out. */
  readonly tokenRefs?: Readonly<Record<string, string>>;
  /** A copy of this original (design-parts.ts). */
  readonly of?: string;
  /** One drawn part set around the middle of its square box, evenly: every part becomes a layer of its own, inside one group. */
  readonly ring?: { readonly count: number; readonly colours?: readonly string[]; readonly names?: readonly string[] };
  readonly embed?: NewEmbed;
  /** The picture lies on a flat surface of a photo (embeds/laid.ts); corners where the layer has its place. */
  readonly surface?: Surface;
}
/** A document that stands on the board: one of the project (`doc`; `from` names another project it is copied out of), or a new one made of `text`. */
export interface NewEmbed { readonly kind: EmbedKind; readonly doc?: string; readonly from?: string; readonly text?: string; readonly name?: string }
type Patch<T> = { readonly [K in keyof T]?: T[K] | null };
export type CanvasOp =
  | { readonly op: 'set-board'; readonly title: string }
  | { readonly op: 'add-page'; readonly id?: string; readonly title: string; readonly order?: number }
  | { readonly op: 'set-page'; readonly page: string; readonly title?: string; readonly order?: number }
  | { readonly op: 'remove-page'; readonly page: string }
  | { readonly op: 'move-frame-to-page'; readonly frame: string; readonly page: string }
  | { readonly op: 'add-frame'; readonly id?: string; readonly page?: string; readonly title: string; readonly device?: DesignDevice; readonly width?: number; readonly height?: number; readonly fill?: string; readonly gradient?: DesignGradient; readonly note?: string; readonly at?: { x: number; y: number }; readonly layers?: readonly NewLayer[] }
  | { readonly op: 'set-frame'; readonly frame: string; readonly title?: string; readonly width?: number; readonly height?: number; readonly fill?: string | null; readonly gradient?: DesignGradient | null; readonly note?: string | null; readonly at?: { x: number; y: number } }
  | { readonly op: 'copy-frame'; readonly frame: string; readonly id?: string; readonly title?: string }
  | { readonly op: 'remove-frame'; readonly frame: string }
  | { readonly op: 'pick-frame'; readonly frame: string }
  /** The layer becomes the original of a component: copies made of it from now on follow it. */
  | { readonly op: 'make-main'; readonly frame: string; readonly layer: string }
  /** An original lets its copies go; a copy goes its own way. */
  | { readonly op: 'let-go'; readonly frame: string; readonly layer: string }
  /** A copy takes everything from its original again. */
  | { readonly op: 'like-main'; readonly frame: string; readonly layer: string }
  /** A note on a layer, or without one on the whole screen. */
  | { readonly op: 'add-note'; readonly id?: string; readonly frame: string; readonly layer?: string; readonly text: string }
  | { readonly op: 'set-note'; readonly note: string; readonly text?: string; readonly done?: boolean }
  | { readonly op: 'remove-note'; readonly note: string }
  | { readonly op: 'add-layer'; readonly frame: string; readonly parent?: string; readonly layer: NewLayer }
  | { readonly op: 'add-embed'; readonly frame: string; readonly embed: NewEmbed; readonly id?: string; readonly parent?: string; readonly name?: string; readonly at?: Partial<DesignPlace> }
  /** The part shows another document of the project (`doc`), or its document gets a new text (`text`: written to the file, whose earlier versions are kept there). */
  | { readonly op: 'set-embed'; readonly frame: string; readonly layer: string; readonly doc?: string; readonly text?: string }
  /** A picture is laid on a flat surface of the photo under it, or lies there another way; corners in the frame. `shown`: what the page shows until the picture is made. */
  | ({ readonly op: 'lay-on'; readonly frame: string; readonly layer: string; readonly shown?: string } & Surface)
  /** It is flat again. */
  | { readonly op: 'lay-off'; readonly frame: string; readonly layer: string }
  | { readonly op: 'add-part'; readonly frame: string; readonly part: string; /** Real words in place of the stand-in ones, in the order of `partWords`; an empty one keeps the stand-in. */ readonly words?: readonly string[]; readonly id?: string; readonly at?: { readonly x: number; readonly y: number }; readonly lang?: 'ko' | 'en' }
  | { readonly op: 'dress-frame'; readonly frame: string; readonly colours: Partial<FrameDress>; readonly shadow?: string | null }
  | { readonly op: 'group-layers'; readonly frame: string; readonly layers: readonly string[]; readonly id?: string; readonly name?: string }
  | { readonly op: 'set-layer'; readonly frame: string; readonly layer: string; readonly name?: string; readonly text?: string; readonly at?: Partial<DesignPlace>; readonly style?: Patch<DesignLayerStyle>; readonly hidden?: boolean; readonly locked?: boolean; readonly svg?: string; /** One colour inside the drawn paths becomes another. */ readonly paint?: { readonly from: string; readonly to: string } }
  | { readonly op: 'ungroup-layer'; readonly frame: string; readonly layer: string }
  | { readonly op: 'copy-layer'; readonly frame: string; readonly layer: string; readonly id?: string; /** Another frame the copy goes to; the same frame when left out. */ readonly to?: string; readonly at?: { readonly x: number; readonly y: number } }
  | { readonly op: 'order-layer'; readonly frame: string; readonly layer: string; readonly to: 'front' | 'back' | 'forward' | 'backward' }
  | { readonly op: 'remove-layer'; readonly frame: string; readonly layer: string };

export const CANVAS_OPS_MAX = 500; // not-policy: steps of one request
const RING_MAX = 60; // not-policy: parts around one middle, a clock face has sixty
const GAP = 80; // not-policy: room between two frames on the board
const NOTE_MAX = 4000; // not-policy: the longest note the board keeps (design-model.ts)
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u;
export class CanvasOpRefused extends Error {}
const refuse = (why: string): never => { throw new CanvasOpRefused(why); };

/** The plain drawing in an SVG text: its paths and plain shapes, with the first colour of a gradient. Scripts, links, styles and pictures are not taken. */
/** A layer's own fill paints every path. A drawing that comes with its colours keeps them: a fill said beside it was meant for the ground. */
const ownColours = (shape: DesignShape | undefined, style: DesignLayerStyle | undefined): DesignLayerStyle | undefined => {
  if (!shape || !style || (!style.fill && !style.gradient) || new Set(shape.paths.map((p) => p.fill)).size < 2) return style;
  const { fill: _f, gradient: _g, ...rest } = style;
  return rest;
};

/** A plain shape of an SVG as the path around it; '' when its numbers do not make one. */
function outline(kind: string, attr: (name: string) => string | undefined): string {
  const n = (name: string): number => { const v = Number.parseFloat(attr(name) ?? '0'); return Number.isFinite(v) ? v : 0; };
  if (kind === 'polygon') { const at = (attr('points') ?? '').trim().split(/[\s,]+/u).map(Number); return at.length >= 6 && at.length % 2 === 0 && at.every(Number.isFinite) ? `M${at.join(' ')}Z` : ''; }
  if (kind === 'rect') {
    const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')], r = Math.min(n('rx') || n('ry'), w / 2, h / 2);
    if (w <= 0 || h <= 0) return '';
    return r > 0 ? `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z` : `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  }
  const rx = kind === 'circle' ? n('r') : n('rx'), ry = kind === 'circle' ? rx : n('ry'), [x, y] = [n('cx'), n('cy')];
  return rx > 0 && ry > 0 ? `M${x - rx} ${y}A${rx} ${ry} 0 1 0 ${x + rx} ${y}A${rx} ${ry} 0 1 0 ${x - rx} ${y}Z` : '';
}

export function svgToShape(svg: string): DesignShape {
  const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'u').exec(tag)?.[1];
  const root = /<svg\b[^>]*>/u.exec(svg)?.[0] ?? refuse('The text is not an SVG drawing');
  const w = Number.parseFloat(attr(root, 'width') ?? ''), h = Number.parseFloat(attr(root, 'height') ?? '');
  const box = (attr(root, 'viewBox') ?? `0 0 ${w} ${h}`).trim().split(/[\s,]+/u).map(Number);
  const grounds = new Map<string, string>();
  for (const g of svg.matchAll(/<(linearGradient|radialGradient)\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gu)) {
    const stop = /stop-color\s*[=:]\s*["']?(#[0-9a-fA-F]{3,8})/u.exec(g[3]!)?.[1];
    if (stop) grounds.set(g[2]!, stop);
  }
  const colour = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const link = /^url\(#([^)]+)\)$/u.exec(value.trim());
    const plain = link ? grounds.get(link[1]!) : value.trim();
    return plain === 'none' || (plain && HEX.test(plain)) ? plain : undefined;
  };
  const paths = [...svg.matchAll(/<(path|circle|ellipse|rect|polygon)\b[^>]*>/gu)].map(([tag, kind]) => {
    if (/\stransform\s*=/u.test(tag)) refuse('A moved or turned path is not read yet: save the drawing with its shapes flattened');
    const stroke = colour(attr(tag, 'stroke')), width = Number.parseFloat(attr(tag, 'stroke-width') ?? '');
    return { d: kind === 'path' ? attr(tag, 'd') ?? '' : outline(kind!, (name) => attr(tag, name)), fill: colour(attr(tag, 'fill')) ?? '#000000', ...(stroke && stroke !== 'none' ? { stroke, strokeWidth: Number.isFinite(width) ? width : 1 } : {}) };
  });
  if (/<g\b[^>]*\stransform\s*=/u.test(svg)) refuse('A moved or turned group is not read yet: save the drawing with its shapes flattened');
  return validShape({ viewBox: box, paths }) ?? refuse('The drawing has no path this board can keep');
}

const ids = (board: DesignBoard): Set<string> => {
  const seen = new Set<string>(board.frames.map((f) => f.id));
  const walk = (layers: readonly DesignLayer[]): void => layers.forEach((l) => { seen.add(l.id); walk(l.children ?? []); });
  board.frames.forEach((f) => walk(f.layers));
  return seen;
};
const free = (seen: Set<string>, wanted: string): string => {
  const base = wanted.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 40) || 'layer';
  let id = base;
  for (let n = 2; seen.has(id); n += 1) id = `${base}-${n}`;
  seen.add(id);
  return id;
};

function ringOf(input: NewLayer): NewLayer {
  const { ring, svg, shape: given, style, ...group } = input, count = ring!.count;
  if (!Number.isInteger(count) || count < 2 || count > RING_MAX) refuse(`A ring has 2 to ${RING_MAX} parts`);
  const shape = svg !== undefined ? svgToShape(svg) : given ?? refuse('A ring needs the drawing of one part');
  if (shape.viewBox[2] !== shape.viewBox[3]) refuse('The one part of a ring is drawn in a square box, around its middle');
  if (ring!.colours?.some((c) => !HEX.test(c))) refuse('The colours of a ring are HEX colours');
  const size = input.at?.w ?? input.at?.h ?? 240; // not-policy: a first size a person then changes
  return { ...group, kind: 'container', at: { ...input.at, w: size, h: size },
    children: Array.from({ length: count }, (_, i) => {
      const fill = ring!.colours?.[Math.min(i, ring!.colours.length - 1)], own = { ...style, ...(fill ? { fill } : {}) };
      return { name: ring!.names?.[i] ?? `${input.name?.trim() || 'Part'} ${i + 1}`, kind: 'container' as const, shape, at: { x: 0, y: 0, w: size, h: size, rotate: Math.round((360 / count) * i * 1000) / 1000 }, ...(Object.keys(own).length ? { style: own } : {}) };
    }) };
}

/** A new layer without a place goes under what is there already, not on top of it. */
const underLast = (frame: DesignFrame, h: number): number => {
  const low = frame.layers.reduce((edge, l) => (l.at ? Math.max(edge, l.at.y + l.at.h) : edge), 8);
  return low + 16 + h <= frame.height ? low + 16 : 24; // not-policy: room between two layers
};

/** A layer from another document brings its links along; those this board cannot follow are left out. */
const linked = (board: DesignBoard, input: NewLayer): NewLayer => ({ ...input,
  ...(input.tokenRefs ? { tokenRefs: Object.fromEntries(Object.entries(input.tokenRefs).filter(([, name]) => board.themeTokens[name])) } : {}),
  ...(input.children ? { children: input.children.map((c) => linked(board, c)) } : {}) });
const painted = (shape: DesignShape, { from, to }: { readonly from: string; readonly to: string }): DesignShape => {
  const old = readColour(from), next = readColour(to) ?? refuse(`${to} is not a colour`), same = (hex: string | undefined): boolean => hex !== undefined && readColour(hex) === old;
  return { ...shape, paths: shape.paths.map((p) => ({ ...p, ...(same(p.fill) ? { fill: next } : {}), ...(same(p.stroke) ? { stroke: next } : {}) })) };
};

function build(seen: Set<string>, input: NewLayer, frame: DesignFrame, inside = false): DesignLayer {
  if (input.ring) return build(seen, ringOf(input), frame, inside);
  if (input.embed) return standing(seen, input, input.embed, frame, inside);
  if (input.surface) { const { surface, ...flat } = input, lies = layLayer(build(seen, flat, frame, inside), surface); return typeof lies === 'string' ? refuse(lies) : lies; }
  const shape = input.svg !== undefined ? svgToShape(input.svg) : input.shape;
  const kind = input.kind ?? (input.text !== undefined ? 'text' : input.imageSrc ? 'image' : 'container');
  const style = ownColours(shape, input.style);
  const name = input.name?.trim() || input.text?.split('\n')[0]?.slice(0, 40).trim() || (shape ? 'Drawing' : kind);
  if (input.id !== undefined && seen.has(input.id)) refuse(`The name ${input.id} is taken`);
  if (input.id !== undefined) seen.add(input.id);
  const { size, face, high } = lettersOf(input.style);
  const ratio = shape ? shape.viewBox[3] / shape.viewBox[2] : 1;
  const w = input.at?.w ?? (shape ? Math.min(240, frame.width / 2) : kind === 'text' ? Math.max(40, Math.min(frame.width - (input.at?.x ?? 24) - 24, Math.max(240, Math.ceil(textWidth(input.text ?? '', size, face))))) : kind === 'button' ? 160 : 200); // not-policy: a first size a person then changes
  const h = input.at?.h ?? (shape ? w * ratio : kind === 'text' ? high * (isLongFigure(input.text ?? '', w - (input.style?.padding?.[1] ?? 0) * 2, size, face) ? 1 : wrapText(input.text ?? '', w - (input.style?.padding?.[1] ?? 0) * 2, size, face, true).length) + (input.style?.padding?.[0] ?? 0) * 2 : kind === 'button' || kind === 'input' ? 44 : 120);
  return {
    id: input.id ?? free(seen, name), name, kind, tokenRefs: { ...input.tokenRefs }, ...(input.of !== undefined ? { of: input.of } : {}), at: { x: input.at?.x ?? 24, y: input.at?.y ?? (inside ? 24 : underLast(frame, h)), w, h, ...(input.at?.rotate ? { rotate: input.at.rotate } : {}) },
    ...(input.text !== undefined ? { text: input.text, measured: true } : {}), ...(style && Object.keys(style).length ? { style } : {}), ...(shape ? { shape } : {}), ...(input.imageSrc ? { imageSrc: input.imageSrc } : {}),
    ...(input.children?.length ? { children: input.children.map((c) => build(seen, c, frame, true)) } : {}),
  };
}

/** A document on the board. Its picture is made by the service, which alone can read the file (embeds/embed-files.ts); until then it is a white sheet. */
function standing(seen: Set<string>, input: NewLayer, embed: NewEmbed, frame: DesignFrame, inside: boolean): DesignLayer {
  if (!isEmbedKind(embed.kind)) refuse('This kind of file cannot stand on a board.');
  const doc = embed.doc ?? (embed.text !== undefined ? `${EMBED_FOLDER}/new` : refuse('A document needs `doc` or `text`'));
  if (!isEmbedPath(doc)) refuse('This document is outside the project folder.');
  const size = embedSize(embed.kind, frame), at = { ...input.at, w: Math.round(input.at?.w ?? size.width), h: Math.round(input.at?.h ?? size.height) };
  const { embed: _e, children: _c, text: _t, ...rest } = input, said = embed.name ?? embed.doc;
  return { ...build(seen, { ...rest, kind: 'image', name: input.name?.trim() || (said ? embedName(said) : '') || 'Document', at, imageSrc: NO_STILL }, frame, inside), imageData: embedData({ kind: embed.kind, path: doc, seen: '', w: at.w, h: at.h }) };
}

/** How the words of a layer are set: their size, their face, the height of a line. */
function lettersOf(style: DesignLayer['style'] | undefined): { readonly size: number; readonly face: Lettering; readonly high: number } {
  const font = parseFontShorthand(style?.font ?? ''), size = font.size ?? 16;
  return { size, face: { ...(font.family ? { family: font.family } : {}), ...(font.weight ? { weight: font.weight } : {}), ...(style?.letterSpacing ? { spacing: style.letterSpacing } : {}) }, high: style?.lineHeight ?? Math.round(size * 1.5) };
}
/** A text that got more words, or larger ones, gets the room for them; it never shrinks what a person made. */
function roomForWords(layer: DesignLayer): DesignLayer {
  if (layer.kind !== 'text' || !layer.at || !layer.text || layer.children?.length) return layer;
  const { size, face, high } = lettersOf(layer.style), [py, px] = layer.style?.padding ?? [0, 0], need = high * wrapText(layer.text, layer.at.w - px * 2, size, face, true).length + py * 2;
  if (isLongFigure(layer.text, layer.at.w - px * 2, size, face)) return layer;
  return need > layer.at.h ? { ...layer, at: { ...layer.at, h: need } } : layer;
}
const textWidth = (text: string, size: number, face: Lettering): number => Math.max(...text.split('\n').map((line) => wordsWidth(line, size, face))) * 1.08; // not-policy: a little room, faces differ

const copyLayer = (seen: Set<string>, layer: DesignLayer): DesignLayer => copyOf((from) => free(seen, from.replace(/-\d+$/u, '')), layer);
const without = <T extends object>(base: T | undefined, patch: Patch<T>): T => {
  const next = { ...base, ...patch } as Record<string, unknown>;
  // Only what the step clears goes: a frame's own empty value (no step of the flow) stays.
  for (const [k, v] of Object.entries(patch)) if (v === null || v === undefined) delete next[k];
  return next as T;
};

/** A group of drawings grows and shrinks as one picture. A card with words and buttons does not: its parts keep their size. */
const grown = (l: DesignLayer, at: Partial<DesignPlace>): { children?: readonly DesignLayer[] } => {
  if (!l.at || !l.children?.length || (at.w === undefined && at.h === undefined) || !l.children.every((c) => c.shape && c.at)) return {};
  const sx = (at.w ?? l.at.w) / l.at.w, sy = (at.h ?? l.at.h) / l.at.h;
  return { children: l.children.map((c) => ({ ...c, at: { ...c.at!, x: c.at!.x * sx, y: c.at!.y * sy, w: c.at!.w * sx, h: c.at!.h * sy } })) };
};

/** Where the children of this layer's parent have their zero, in the frame. */
function parentAt(layers: readonly DesignLayer[], id: string, x = 0, y = 0): { readonly x: number; readonly y: number } | null {
  if (layers.some((l) => l.id === id)) return { x, y };
  for (const l of layers) { const found = l.children && parentAt(l.children, id, x + (l.at?.x ?? 0), y + (l.at?.y ?? 0)); if (found) return found; }
  return null;
}
function laidAs(layer: DesignLayer, step: Extract<CanvasOp, { op: 'lay-on' }>, from: { readonly x: number; readonly y: number }): DesignLayer | string {
  const corners = Array.isArray(step.corners) ? step.corners.map((p) => ({ x: Number(p?.x) - from.x, y: Number(p?.y) - from.y })) as unknown as NonNullable<Surface['corners']> : step.corners;
  const next = layLayer(layer, { ...(corners !== undefined ? { corners } : {}), ...(step.fit !== undefined ? { fit: step.fit } : {}), ...(step.size !== undefined ? { size: step.size } : {}), ...(step.printed !== undefined ? { printed: step.printed === true } : {}) });
  return typeof next !== 'string' && step.shown ? { ...next, imageSrc: step.shown } : next;
}
/** The corners of a picture on a surface, in the frame, or null for every other layer. */
export function cornersOf(frame: DesignFrame, id: string): readonly { readonly x: number; readonly y: number }[] | null {
  const from = parentAt(frame.layers, id);
  let found: DesignLayer | undefined;
  if (from) inList(frame.layers, id, (list, i) => { found = list[i]; return list; });
  const laid = found && laidOf(found);
  return laid && found!.at && from ? surfaceOf(laid, found!.at).map((p) => ({ x: p.x + from.x, y: p.y + from.y })) : null;
}

/** The frame with some layers at other places, as `set-layer` would leave them: what a drag shows before it is let go. */
export function withPlaces(frame: DesignFrame, steps: readonly CanvasOp[]): DesignFrame {
  const at = new Map(steps.flatMap((s) => (s.op === 'set-layer' && s.at ? [[s.layer, s.at] as const] : [])));
  const lies = new Map(steps.flatMap((s) => (s.op === 'lay-on' ? [[s.layer, s] as const] : [])));
  const walk = (list: readonly DesignLayer[]): readonly DesignLayer[] => list.map((l) => {
    const laid = lies.get(l.id);
    if (laid) { const next = laidAs(l, laid, parentAt(frame.layers, l.id)!); return typeof next === 'string' ? l : next; }
    const to = at.get(l.id), next = l.children ? { ...l, children: walk(l.children) } : l;
    return to && l.at ? { ...next, at: { ...l.at, ...to }, ...grown(next, to) } : next;
  });
  return at.size || lies.size ? { ...frame, layers: walk(frame.layers) } : frame;
}

/** Change the list that holds the layer. The answer says whether it was found. */
function inList(layers: readonly DesignLayer[], id: string, change: (list: readonly DesignLayer[], index: number) => readonly DesignLayer[]): readonly DesignLayer[] | null {
  const index = layers.findIndex((l) => l.id === id);
  if (index >= 0) return change(layers, index);
  for (const [i, layer] of layers.entries()) {
    const inner = layer.children && inList(layer.children, id, change);
    if (inner) return layers.map((l, n) => (n === i ? { ...l, children: inner } : l));
  }
  return null;
}

const AT_THE_FOOT = ['bottom-tabs', 'footer'];

/** On a laptop screen the store takes a group, a button or a field only with a name of its own (data-el-lint.ts); nobody at the board has to know that. */
function nameForLaptops(frames: readonly DesignFrame[]): DesignFrame[] {
  const used = new Set<string>(), all = new Set<string>();
  const each = (layers: readonly DesignLayer[], visit: (l: DesignLayer) => void): void => { for (const l of layers) { visit(l); if (l.children) each(l.children, visit); } };
  for (const f of frames) each(f.layers, (l) => { if (l.dataEl) all.add(l.dataEl); });
  let n = 1;
  const name = (l: DesignLayer): DesignLayer => {
    let own = l.dataEl?.trim() ? l.dataEl : undefined;
    if (own !== undefined ? used.has(own) : ['container', 'button', 'input', 'component'].includes(l.kind)) {
      do { own = `design.layer.${n++}`; } while (all.has(own));
      all.add(own);
    }
    if (own !== undefined) used.add(own);
    const children = l.children?.map(name);
    return own === l.dataEl && (!children || children.every((c, i) => c === l.children![i])) ? l : { ...l, ...(own !== undefined ? { dataEl: own } : {}), ...(children ? { children } : {}) };
  };
  return frames.map((f) => (f.device === 'desktop' ? { ...f, layers: f.layers.map(name) } : f));
}

export function applyCanvasOps(board: DesignBoard, ops: readonly CanvasOp[], updatedAt: string): { readonly board: DesignBoard; readonly made: readonly string[] } {
  if (!Array.isArray(ops) || ops.length === 0) refuse('No step was given');
  if (ops.length > CANVAS_OPS_MAX) refuse(`At most ${CANVAS_OPS_MAX} steps at once`);
  let seen = ids(board);
  const made: string[] = [];
  let frames: readonly DesignFrame[] = board.frames;
  let title = board.title;
  let notes = board.layerNotes ?? [];
  const words = (text: unknown): string => (typeof text === 'string' && text.trim() && text.length <= NOTE_MAX ? text.trim() : refuse(`A note has 1 to ${NOTE_MAX} letters`));
  let pages: readonly { readonly id: string; readonly title: string }[] = board.pages ?? [{ id: 'default', title: 'Page 1' }];
  const frameAt = (id: string): DesignFrame => frames.find((f) => f.id === id) ?? refuse(`There is no frame ${id}`);
  const put = (id: string, next: (f: DesignFrame) => DesignFrame): void => { frameAt(id); frames = frames.map((f) => (f.id === id ? next(f) : f)); };
  const layers = (id: string, layer: string, change: (list: readonly DesignLayer[], index: number) => readonly DesignLayer[]): void =>
    put(id, (f) => ({ ...f, layers: inList(f.layers, layer, change) ?? refuse(`There is no layer ${layer} in ${id}`) }));
  const nextPlace = (page?: string): { x: number; y: number } => ({ x: framePlaces({ ...board, frames: frames.filter((f) => pageOf({ pages }, f) === pageOf({ pages }, { page })) }).reduce((edge, p) => Math.max(edge, p.x + p.w + GAP), 0), y: 0 });

  /** What was taken out gives its names back, so one call can put a new drawing in the place of an old one. A name still used elsewhere stays taken. */
  const namesLeft = (): void => { seen = ids({ ...board, frames }); };
  const holdPlaces = (): void => { const now = framePlaces({ ...board, frames }); frames = frames.map((f, i) => (f.at ? f : { ...f, at: { x: now[i]!.x, y: now[i]!.y } })); };

  for (const step of ops) {
    switch (step.op) {
      case 'set-board': {
        if (!step.title.trim()) refuse('A document needs a name');
        title = step.title.trim(); break;
      }
      case 'add-page': {
        const id = step.id ?? free(seen, step.title); if (pages.some(p => p.id === id)) refuse(`The name ${id} is taken`);
        const page = { id, title: step.title }; const at = step.order === undefined ? pages.length : Math.max(0, Math.min(pages.length, step.order));
        pages = [...pages.slice(0, at), page, ...pages.slice(at)]; made.push(id); break;
      }
      case 'set-page': {
        if (!pages.some(p => p.id === step.page)) refuse(`There is no page ${step.page}`);
        const next = pages.map(p => p.id === step.page ? { ...p, ...(step.title === undefined ? {} : { title: step.title }) } : p);
        if (step.order === undefined) pages = next; else { const item = next.find(p => p.id === step.page)!; const rest = next.filter(p => p.id !== step.page); const at = Math.max(0, Math.min(rest.length, step.order)); pages = [...rest.slice(0, at), item, ...rest.slice(at)]; }
        break;
      }
      case 'remove-page': {
        if (pages.length <= 1) refuse('A board needs one page');
        const i = pages.findIndex((p) => p.id === step.page); if (i < 0) refuse(`There is no page ${step.page}`);
        const target = pages[i - 1] ?? pages[i + 1]!, before = pages; // its frames go to the page beside it: a page taken out never takes drawings with it
        frames = frames.map((f) => (pageOf({ pages: before }, f) === step.page ? { ...f, page: target.id } : f));
        pages = pages.filter((p) => p.id !== step.page); break;
      }
      case 'move-frame-to-page': {
        if (!pages.some(p => p.id === step.page)) refuse(`There is no page ${step.page}`); put(step.frame, (f) => ({ ...f, page: step.page })); break;
      }
      case 'add-frame': {
        holdPlaces();
        const spec = DESIGN_DEVICE_SPECS[step.device ?? board.activeDevice] ?? refuse('Unknown device');
        if (step.id !== undefined && seen.has(step.id)) refuse(`The name ${step.id} is taken`);
        if (step.page !== undefined && !pages.some((p) => p.id === step.page)) refuse(`There is no page ${step.page}`);
        const id = step.id ?? free(seen, step.title); seen.add(id);
        const bare: DesignFrame = { id, title: step.title, stepId: null, device: spec.device, width: step.width ?? spec.width, height: step.height ?? spec.height, at: step.at ?? nextPlace(step.page), ...(step.page !== undefined ? { page: step.page } : {}), fill: step.fill ?? '#ffffff',
          ...(step.gradient ? { gradient: step.gradient } : {}), ...(step.note ? { note: step.note } : {}), layers: [] };
        frames = [...frames, { ...bare, layers: (step.layers ?? []).reduce<readonly DesignLayer[]>((all, l: NewLayer) => [...all, build(seen, l, { ...bare, layers: all })], []) }]; made.push(id);
        break;
      }
      case 'set-frame': {
        const { op: _op, frame, ...rest } = step;
        put(frame, (f) => without(f, rest as Patch<DesignFrame>));
        break;
      }
      case 'copy-frame': {
        holdPlaces();
        const from = frameAt(step.frame), id = step.id !== undefined ? (seen.has(step.id) ? refuse(`The name ${step.id} is taken`) : step.id) : free(seen, from.id.replace(/-\d+$/u, ''));
        seen.add(id);
        const { picked: _picked, playtestPins: _pins, verification: _seen, ...rest } = from;
        frames = [...frames, { ...rest, id, title: step.title ?? `${from.title} 2`, stepId: null, at: nextPlace(from.page), layers: from.layers.map((l) => copyLayer(seen, l)) }]; made.push(id);
        break;
      }
      case 'remove-frame': {
        if (board.steps.some((s) => s.frameId === step.frame)) refuse('This frame belongs to a step of the flow: take it out of the flow first');
        frameAt(step.frame); frames = frames.filter((f) => f.id !== step.frame); namesLeft();
        break;
      }
      case 'pick-frame': frameAt(step.frame); frames = frames.map((f) => { const { picked: _was, ...rest } = f; return f.id === step.frame ? { ...rest, picked: true } : rest; }); break;
      case 'add-layer': {
        const layer = build(seen, linked(board, step.layer), frameAt(step.frame), step.parent !== undefined); made.push(layer.id);
        if (step.parent) layers(step.frame, step.parent, (list, i) => list.map((l, n) => (n === i ? { ...l, children: [...(l.children ?? []), layer] } : l)));
        else put(step.frame, (f) => ({ ...f, layers: [...f.layers, layer] }));
        break;
      }
      case 'add-embed': {
        const { op: _op, frame, parent, ...layer } = step, one = build(seen, layer, frameAt(frame), parent !== undefined); made.push(one.id);
        if (parent) layers(frame, parent, (list, i) => list.map((l, n) => (n === i ? { ...l, children: [...(l.children ?? []), one] } : l)));
        else put(frame, (f) => ({ ...f, layers: [...f.layers, one] }));
        break;
      }
      case 'set-embed': layers(step.frame, step.layer, (list, i) => list.map((l, n) => {
        if (n !== i) return l;
        const ref = embedOf(l) ?? refuse(`${step.layer} is not a document`);
        if (step.doc === undefined) return step.text === undefined ? refuse('A document needs `doc` or `text`') : l; // its text is a file, not the board
        if (!isEmbedPath(step.doc)) refuse('This document is outside the project folder.');
        return { ...l, ...(l.name === embedName(ref.path) ? { name: embedName(step.doc) } : {}), imageData: embedData({ ...ref, path: step.doc, seen: '' }) };
      })); break;
      case 'lay-on': case 'lay-off': {
        const from = parentAt(frameAt(step.frame).layers, step.layer) ?? { x: 0, y: 0 };
        layers(step.frame, step.layer, (list, i) => list.map((l, n) => { if (n !== i) return l; const next = step.op === 'lay-off' ? takeOff(l) : laidAs(l, step, from); return typeof next === 'string' ? refuse(next) : next; }));
        break;
      }
      case 'add-part': {
        const target = frameAt(step.frame);
        const plain = buildWireframePart(step.part, target.width, { lang: step.lang }), partLayer = plain && step.words?.length ? withWords(plain, step.words) : plain;
        if (!partLayer) refuse(`Unknown part ${step.part}`);
        const pw = partLayer!.at?.w ?? target.width;
        const foot = (l: DesignLayer): boolean => (l.at?.y ?? 0) + (l.at?.h ?? 0) >= target.height && (l.at?.h ?? 0) < target.height / 4; // what is added next goes above the tabs, not under the screen
        const maxBottom = target.layers.filter((l) => !foot(l)).reduce((bottom, l) => Math.max(bottom, (l.at?.y ?? 0) + (l.at?.h ?? 0)), 0);
        const x = step.at ? Math.max(0, Math.min(step.at.x, Math.max(0, target.width - pw))) : 0;
        const y = step.at ? Math.max(0, step.at.y) : Math.max(maxBottom === 0 ? 0 : maxBottom + 12, AT_THE_FOOT.includes(step.part) ? target.height - (partLayer!.at?.h ?? 0) : 0);
        const layer = build(seen, { ...partLayer!, ...(step.id !== undefined ? { id: step.id } : {}), at: { ...partLayer!.at!, x, y } }, target);
        made.push(layer.id);
        put(step.frame, (f) => ({ ...f, layers: [...f.layers, layer] }));
        break;
      }
      case 'dress-frame': {
        const bad = Object.values({ ...step.colours, ...(step.shadow ? { shadow: step.shadow } : {}) }).find((c) => typeof c !== 'string' || !/^#[0-9a-f]{6}$/iu.test(c));
        if (bad !== undefined) refuse(`Not a colour: ${String(bad)}`);
        put(step.frame, (f) => ({ ...f, ...(step.colours.ground ? { fill: step.colours.ground, gradient: undefined } : {}), layers: f.layers.map((l) => dressed(l, step.colours, step.shadow ?? undefined)) }));
        break;
      }
      case 'group-layers': {
        const want = [...new Set(step.layers)];
        if (want.length < 2) refuse('Choose at least two layers to group');
        if (step.id !== undefined && seen.has(step.id)) refuse(`The name ${step.id} is taken`);
        layers(step.frame, want[0]!, (list) => {
          const picked = list.filter((l) => want.includes(l.id));
          if (picked.length !== want.length) refuse('Layers to group must lie side by side: at the top of the frame, or inside the same group');
          const minX = Math.min(...picked.map((l) => l.at?.x ?? 0)), minY = Math.min(...picked.map((l) => l.at?.y ?? 0));
          const maxX = Math.max(...picked.map((l) => (l.at?.x ?? 0) + (l.at?.w ?? 0))), maxY = Math.max(...picked.map((l) => (l.at?.y ?? 0) + (l.at?.h ?? 0)));
          const gid = step.id ?? free(seen, step.name ?? 'group');
          seen.add(gid);
          const grouped: DesignLayer = {
            id: gid, name: step.name?.trim() || 'Group', kind: 'container', tokenRefs: {},
            at: { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) },
            children: picked.map((l) => (l.at ? { ...l, at: { ...l.at, x: l.at.x - minX, y: l.at.y - minY } } : l)),
          };
          const firstAt = list.findIndex((l) => want.includes(l.id));
          made.push(gid);
          return list.flatMap((l, i) => (i === firstAt ? [grouped] : want.includes(l.id) ? [] : [l]));
        });
        break;
      }
      case 'ungroup-layer': layers(step.frame, step.layer, (list, i) => {
        const group = list[i]!, at = group.at;
        if (!group.children?.length || !at) return refuse('This layer is no group');
        if (at.rotate) refuse('A turned group cannot be taken apart: turn it back first');
        // A group that shows something itself (a card with its ground) leaves that behind as a layer of its own.
        const { children, ...own } = group, shows = group.shape || group.imageSrc || group.text !== undefined || (group.style && Object.keys(group.style).some((k) => k !== 'opacity' && k !== 'padding')) || group.tokenRefs.fill;
        const out = children.map((c) => (c.at ? { ...c, at: { ...c.at, x: c.at.x + at.x, y: c.at.y + at.y } } : c));
        made.push(...out.map((c) => c.id));
        return [...list.slice(0, i), ...(shows ? [own] : []), ...out, ...list.slice(i + 1)];
      }); break;
      case 'set-layer': if (step.at) put(step.frame, standFree); layers(step.frame, step.layer, (list, i) => list.map((l, n) => {
        if (n !== i) return l;
        if (step.style?.corners != null && !isValidQuad(step.style.corners)) throw new Error('design canvas: corners must be a convex quadrilateral');
        const { hidden: _h, locked: _l, style: _s, ...rest } = l;
        const style = step.style ? without(l.style, step.style) : l.style, hidden = step.hidden ?? l.hidden, locked = step.locked ?? l.locked;
        return { ...rest, ...(step.name !== undefined ? { name: step.name } : step.text?.trim() && l.name === l.text ? { name: step.text.trim() } : {}), ...(step.text !== undefined ? { text: step.text } : {}),
          ...(step.at ? { at: { ...l.at!, ...step.at }, ...grown(l, step.at) } : {}), ...(step.svg !== undefined ? { shape: svgToShape(step.svg) } : step.paint && l.shape ? { shape: painted(l.shape, step.paint) } : {}),
          ...(style && Object.keys(style).length ? { style } : {}), ...(hidden ? { hidden: true } : {}), ...(locked ? { locked: true } : {}) };
      })); break;
      case 'copy-layer': {
        if (step.id !== undefined && seen.has(step.id)) refuse(`The name ${step.id} is taken`);
        if (step.id !== undefined) seen.add(step.id);
        const twin = (from: DesignLayer): DesignLayer => {
          const copy = { ...copyLayer(seen, from), ...(step.id !== undefined ? { id: step.id } : {}), ...(from.at ? { at: { ...from.at, ...(step.at ?? { x: from.at.x + 16, y: from.at.y + 16 }) } } : {}) }; // not-policy: a copy that can be seen beside its original
          made.push(copy.id);
          return copy;
        };
        if (step.to === undefined || step.to === step.frame) layers(step.frame, step.layer, (list, i) => [...list.slice(0, i + 1), twin(list[i]!), ...list.slice(i + 1)]);
        else {
          let from: DesignLayer | undefined;
          inList(frameAt(step.frame).layers, step.layer, (list, i) => { from = list[i]; return list; });
          const copy = twin(from ?? refuse(`There is no layer ${step.layer} in ${step.frame}`));
          put(step.to, (f) => ({ ...f, layers: [...f.layers, copy] }));
        }
        break;
      }
      case 'order-layer': layers(step.frame, step.layer, (list, i) => {
        const rest = list.filter((_, n) => n !== i), to = step.to === 'front' ? rest.length : step.to === 'back' ? 0 : step.to === 'forward' ? Math.min(rest.length, i + 1) : Math.max(0, i - 1);
        return [...rest.slice(0, to), list[i]!, ...rest.slice(to)];
      }); break;
      case 'make-main': layers(step.frame, step.layer, (list, i) => {
        if (list[i]!.of !== undefined) refuse('This layer belongs to a copy of a component already');
        return list.map((l, n) => (n === i ? { ...l, main: true } : l));
      }); break;
      case 'let-go': layers(step.frame, step.layer, (list, i) => list.map((l, n) => { if (n !== i) return l; const { main: _m, of: _o, ...own } = l; return own; })); break;
      case 'like-main': layers(step.frame, step.layer, (list, i) => {
        const main = mainsOf(frames).find((m) => m.layer.id === list[i]!.of) ?? refuse('This layer is no copy of a component');
        return list.map((l, n) => (n === i ? likeMain((from) => free(seen, from.replace(/-\d+$/u, '')), l, main.layer) : l));
      }); break;
      case 'remove-layer': layers(step.frame, step.layer, (list, i) => list.filter((_, n) => n !== i)); namesLeft(); break;
      case 'add-note': {
        const at = { frameId: step.frame, layerId: step.layer ?? step.frame };
        if (!placeOf(frames, at)) refuse(`There is no ${step.layer ? `layer ${step.layer} in` : 'frame'} ${step.frame}`);
        if (step.id !== undefined && notes.some((n) => n.id === step.id)) refuse(`The name ${step.id} is taken`);
        let n = notes.length + 1; while (notes.some((one) => one.id === `note-${n}`)) n += 1;
        const id = step.id ?? `note-${n}`;
        notes = [...notes, { id, ...at, text: words(step.text), status: 'open' }]; made.push(id); break;
      }
      case 'set-note': {
        if (!notes.some((n) => n.id === step.note)) refuse(`There is no note ${step.note}`);
        const text = step.text === undefined ? undefined : words(step.text);
        notes = notes.map((n) => { if (n.id !== step.note) return n; const { failureReason: _was, ...own } = n; return { ...own, ...(text !== undefined ? { text } : {}), ...(step.done !== undefined ? { status: step.done ? 'done' as const : 'open' as const } : {}) }; });
        break;
      }
      case 'remove-note': if (!notes.some((n) => n.id === step.note)) refuse(`There is no note ${step.note}`); notes = notes.filter((n) => n.id !== step.note); break;
      default: refuse(`Unknown step ${String((step as { op?: unknown }).op)}`);
    }
  }
  // Words, a face or a width that changed: from now on their lines are measured, and a text gets the room they need unless a person gave its height.
  for (const step of ops) {
    if (step.op !== 'set-layer') continue;
    const { text, at, style } = step, told = text !== undefined || style?.font !== undefined;
    if (!told && at?.w === undefined && style?.letterSpacing === undefined && style?.padding === undefined && style?.lineHeight === undefined) continue;
    const settled = (l: DesignLayer): DesignLayer => { const next = l.text === undefined ? l : { ...l, measured: true }; return at?.h === undefined && (told || style?.lineHeight !== undefined) ? roomForWords(next) : next; };
    frames = frames.map((f) => (f.id === step.frame ? { ...f, layers: inList(f.layers, step.layer, (list, i) => list.map((l, n) => (n === i ? settled(l) : l))) ?? f.layers } : f));
  }
  frames = followMains(board.frames, frames, (from) => free(seen, from.replace(/-\d+$/u, '')));
  frames = nameForLaptops(frames.map((f) => (isFreeFrame(f) ? standFree(f) : f)));
  const checked = validateDesignBoard({ ...board, title, ...(board.pages || pages.length > 1 || pages[0]?.title !== 'Page 1' ? { pages } : {}), ...(board.layerNotes || notes.length ? { layerNotes: notes } : {}), frames, updatedAt });
  if (!checked.ok) return refuse(checked.errors.slice(0, 3).join('; '));
  return { board: checked.board, made };
}

/** The page a frame stands on; one without a page, or with a page that is gone, stands on the first kept one. */
export function pageOf(board: { readonly pages?: DesignBoard['pages'] }, frame: { readonly page?: string }): string {
  const pages = board.pages ?? [];
  return pages.find((p) => p.id === frame.page)?.id ?? pages.find((p) => p.id === 'default')?.id ?? pages[0]?.id ?? 'default';
}

/** Every frame's place on the board; a frame of an older board, without a place, stands in a row under the others. */
export function framePlaces(board: DesignBoard): ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }> {
  const under = board.frames.reduce((edge, f) => (f.at ? Math.max(edge, f.at.y + f.height + GAP * 2) : edge), 0);
  let x = 0;
  return board.frames.map((f) => {
    if (f.at) return { id: f.id, x: f.at.x, y: f.at.y, w: f.width, h: f.height };
    const place = { id: f.id, x, y: under, w: f.width, h: f.height };
    x += f.width + GAP;
    return place;
  });
}

/** A short text of the board for a conversation: names, places, words. */
const embedLine = (l: DesignLayer): string | undefined => { const ref = embedOf(l); return ref ? `${ref.kind} ${ref.path}` : laidOf(l) ? 'picture on a surface' : undefined; };
export function describeBoard(board: DesignBoard): string {
  const line = (l: DesignLayer, depth: number): string[] => [`${'  '.repeat(depth)}- ${l.id} (${l.shape ? 'drawing' : embedLine(l) ?? l.kind}) ${l.name}${l.at ? ` at ${Math.round(l.at.x)},${Math.round(l.at.y)} ${Math.round(l.at.w)}x${Math.round(l.at.h)}` : ''}${l.text !== undefined ? ` «${l.text}»` : ''}${l.main ? ' ORIGINAL' : l.of !== undefined ? ` copy of ${l.of}` : ''}${l.hidden ? ' hidden' : ''}${l.locked ? ' locked' : ''}`, ...(l.children ?? []).flatMap((c) => line(c, depth + 1))];
  return [`${board.id} · ${board.title}`, ...board.frames.flatMap((f) => [`# ${f.id} · ${f.title} ${f.width}x${f.height}${f.picked ? ' PICKED' : ''}${f.note ? ` · ${f.note}` : ''}`, ...f.layers.flatMap((l) => line(l, 0))]), ...openNotes(board).flatMap((n) => { const at = placeOf(board.frames, n); return at ? [`! note ${n.id} on ${at.layer ? `${n.layerId} in ` : ''}${n.frameId}: ${n.text}`] : []; })].join('\n');
}
