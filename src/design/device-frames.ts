/**
 * DESIGN-DEVICE-FRAMES — the screens people draw for, a screen that keeps its layout when it becomes another device, and several screens on one
 * sheet with the body of their device around them. The sheet is one drawing like a frame is: the page shows it and the picture file is made of it.
 */
import type { CanvasOp } from './canvas-ops.js';
import type { DesignBoard, DesignDevice, DesignFrame, DesignLayer } from './design-model.js';
import { drawFrame, drawText, fontStack, type DrawNode } from './free-canvas.js';

export type DeviceBody = 'phone' | 'tablet' | 'computer';
export interface DeviceScreen { readonly id: string; readonly label: string; readonly device: DesignDevice; readonly width: number; readonly height: number; readonly body: DeviceBody }
/** Points as the makers name them, upright. 출처: Apple Human Interface Guidelines · Layout, Material Design window sizes */
export const DEVICE_SCREENS: readonly DeviceScreen[] = [
  { id: 'iphone-pro', label: 'iPhone 17 · 17 Pro', device: 'mobile', width: 402, height: 874, body: 'phone' },
  { id: 'iphone-max', label: 'iPhone 17 Pro Max', device: 'mobile', width: 440, height: 956, body: 'phone' },
  { id: 'iphone-air', label: 'iPhone Air', device: 'mobile', width: 420, height: 912, body: 'phone' },
  { id: 'iphone-e', label: 'iPhone 16e', device: 'mobile', width: 390, height: 844, body: 'phone' },
  { id: 'android', label: 'Android', device: 'mobile', width: 412, height: 915, body: 'phone' },
  { id: 'ipad-mini', label: 'iPad mini', device: 'desktop', width: 744, height: 1133, body: 'tablet' },
  { id: 'ipad-11', label: 'iPad 11″', device: 'desktop', width: 834, height: 1210, body: 'tablet' },
  { id: 'ipad-13', label: 'iPad 13″', device: 'desktop', width: 1032, height: 1376, body: 'tablet' },
  { id: 'desktop-1280', label: 'Desktop 1280', device: 'web', width: 1280, height: 800, body: 'computer' },
  { id: 'desktop-1440', label: 'Desktop 1440', device: 'web', width: 1440, height: 900, body: 'computer' },
  { id: 'desktop-1920', label: 'Desktop 1920', device: 'web', width: 1920, height: 1080, body: 'computer' },
];
/** The device a frame is drawn for; a page longer than the screen still belongs to its width. */
export const deviceOf = (frame: Pick<DesignFrame, 'width' | 'height'>): DeviceScreen | undefined => DEVICE_SCREENS.find((d) => d.width === frame.width && d.height === frame.height) ?? DEVICE_SCREENS.find((d) => d.width === frame.width && frame.height > d.height);
/** The name of a new screen: its device, with a number only when another screen has that name. */
export function screenName(device: string, taken: readonly string[]): string {
  let name = device;
  for (let n = 2; taken.includes(name); n += 1) name = `${device} ${n}`;
  return name;
}
/** Is this name the one the screen got from its device, and not one a person wrote? */
export const isScreenName = (title: string, device: string): boolean => title === device || (title.startsWith(`${device} `) && /^\d+$/u.test(title.slice(device.length + 1)));
export const bodyOf = (frame: Pick<DesignFrame, 'width' | 'height'>): DeviceBody => deviceOf(frame)?.body ?? (frame.width <= 480 ? 'phone' : frame.width < 1100 && frame.height > frame.width ? 'tablet' : 'computer'); // not-policy: where the makers' own sizes end

/**
 * A frame becomes another size and its layers keep their edges: what runs from side to side still does, what stands at the right or at the foot
 * stays there, the middle stays the middle. What begins under or over a thing that stays at the left stays with it (a name over its price). Things of one kind in a row (two cards, three tabs) share the room and keep what is between them.
 */
export function fitSteps(frame: DesignFrame, to: { readonly width: number; readonly height: number }): readonly CanvasOp[] {
  const steps: CanvasOp[] = [{ op: 'set-frame', frame: frame.id, width: to.width, height: to.height }];
  const side = (at: number, size: number, was: number, is: number): { readonly at: number; readonly size: number } => {
    const before = at, after = was - at - size, grow = is - was;
    if (grow === 0) return { at, size };
    if (size >= was * 0.6 && Math.abs(before - after) <= was * 0.12) return { at, size: Math.max(1, size + grow) }; // not-policy: runs from side to side
    if (size > was) return { at, size }; // wider than the screen: it begins where it began
    if (Math.abs(before - after) <= 2) return { at: at + grow / 2, size };
    return after < before ? { at: at + grow, size } : { at, size };
  };
  const fit = (layers: readonly DesignLayer[], was: { w: number; h: number }, is: { w: number; h: number }): void => {
    const rows = sharing(layers, was.w, is.w);
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= 2;
    /** Does it stand at the right edge? Not what begins in the left half, stands over such a thing, or follows one in a row of alike height (chips). */
    const right = (l: DesignLayer, seen: readonly DesignLayer[] = []): boolean => {
      const { x, y, w, h } = l.at!, others = layers.filter((o) => o !== l && o.at && !seen.includes(o));
      if (is.w === was.w || side(x, w, was.w, is.w).at !== x + is.w - was.w) return false;
      if (x < was.w * 0.45) return false; // not-policy: read from the left
      if (others.some((o) => near(o.at!.x, x) && !near(o.at!.y, y) && !rows.has(o.id) && side(o.at!.x, o.at!.w, was.w, is.w).at === o.at!.x)) return false;
      const before = others.find((o) => near(o.at!.y, y) && near(o.at!.h, h) && x - o.at!.x - o.at!.w >= 0 && x - o.at!.x - o.at!.w <= 24); // not-policy: the air inside one row of chips
      return !before || right(before, [...seen, l]);
    };
    for (const layer of layers) {
      if (!layer.at || layer.locked) continue;
      const { x, y, w, h } = layer.at, own = side(x, w, was.w, is.w), foot = was.h - y - h;
      const across = rows.get(layer.id) ?? (own.at === x + is.w - was.w && is.w !== was.w && !right(layer) ? { at: x, size: w } : own);
      // Down the page only what fills it, or stands at its foot, moves: the rest is read from the top.
      const down = is.h === was.h ? { at: y, size: h } : y <= 8 && foot <= 8 ? { at: y, size: Math.max(1, h + is.h - was.h) } : foot < was.h * 0.12 && y > was.h * 0.7 ? { at: y + is.h - was.h, size: h } : { at: y, size: h }; // not-policy: a bar at the foot
      const at = { x: Math.round(across.at), y: Math.round(down.at), w: Math.round(across.size), h: Math.round(down.size) };
      if (at.x === x && at.y === y && at.w === w && at.h === h) continue;
      steps.push({ op: 'set-layer', frame: frame.id, layer: layer.id, at });
      if (layer.children?.length && !layer.shape) fit(layer.children, { w, h }, { w: at.w, h: at.h });
    }
  };
  fit(frame.layers, { w: frame.width, h: frame.height }, { w: to.width, h: to.height });
  return steps;
}

/** A frame that grows does not cover its neighbours: when it would reach the next one, everything beside it (or under it) moves on by the same step. */
export function asideSteps(places: ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }>, id: string, to: { readonly width: number; readonly height: number }): readonly CanvasOp[] {
  const me = places.find((p) => p.id === id);
  if (!me) return [];
  const right = me.x + me.w, foot = me.y + me.h, across = to.width - me.w, down = to.height - me.h;
  const beside = across > 0 ? places.filter((p) => p.id !== id && p.x >= right && p.y < me.y + to.height && p.y + p.h > me.y) : [];
  const under = down > 0 ? places.filter((p) => p.id !== id && p.y >= foot && p.x < me.x + to.width && p.x + p.w > me.x) : [];
  const step = (list: typeof places, reached: boolean, x: number, y: number): CanvasOp[] => (reached ? list.map((p) => ({ op: 'set-frame', frame: p.id, at: { x: p.x + x, y: p.y + y } })) : []);
  return [...step(beside, beside.some((p) => p.x < me.x + to.width), across, 0), ...step(under, under.some((p) => p.y < me.y + to.height), 0, down)];
}

/** Rows of alike things that together run from side to side: each gets its share of the new width. */
function sharing(layers: readonly DesignLayer[], was: number, is: number): ReadonlyMap<string, { readonly at: number; readonly size: number }> {
  const out = new Map<string, { at: number; size: number }>(), open = layers.filter((l) => l.at && !l.at.rotate && !l.shape);
  for (const first of open) {
    if (out.has(first.id) || was === is) continue;
    const row = open.filter((l) => !out.has(l.id) && Math.abs(l.at!.y - first.at!.y) <= 1 && Math.abs(l.at!.w - first.at!.w) <= 1 && Math.abs(l.at!.h - first.at!.h) <= 1).sort((a, b) => a.at!.x - b.at!.x);
    const start = row[0]!.at!.x, end = row.at(-1)!.at!.x + row.at(-1)!.at!.w, between = row.slice(1).map((l, i) => l.at!.x - row[i]!.at!.x - row[i]!.at!.w);
    if (row.length < 2 || row.some((l) => l.locked) || between.some((gap) => gap < 0 || Math.abs(gap - between[0]!) > 2) || end - start < was * 0.6 || Math.abs(start - (was - end)) > was * 0.12) continue; // not-policy: runs from side to side
    const cell = first.at!.w, small = cell < was * 0.2; // not-policy: icons and dots keep their size, only the room between them grows
    const size = small ? cell : Math.max(1, cell + (is - was) / row.length), step = small ? (is - was + end - start - cell) / (row.length - 1) : size + between[0]!;
    row.forEach((l, i) => out.set(l.id, { at: start + i * step, size }));
  }
  return out;
}

/** What stands around a screen, in the screen's own points. */
const AROUND: Readonly<Record<DeviceBody, { readonly side: number; readonly top: number; readonly foot: number; readonly corner: number; readonly inner: number }>> = {
  phone: { side: 12, top: 12, foot: 12, corner: 64, inner: 52 }, tablet: { side: 22, top: 22, foot: 22, corner: 40, inner: 18 }, computer: { side: 1, top: 36, foot: 1, corner: 12, inner: 11 },
};
const rect = (x: number, y: number, width: number, height: number, rx: number, fill: string, more: Record<string, string | number> = {}): DrawNode => ({ tag: 'rect', attrs: { x, y, width, height, rx, fill, ...more } });

export interface Drawn { readonly node: DrawNode; readonly width: number; readonly height: number }
/** One frame, with its device around it when asked. */
export function inDevice(board: DesignBoard, frame: DesignFrame, body: boolean, prefix = frame.id): Drawn {
  const screen = drawFrame(board, frame, prefix);
  if (!body) return { node: screen, width: frame.width, height: frame.height };
  const kind = bodyOf(frame), a = AROUND[kind], width = frame.width + a.side * 2, height = frame.height + a.top + a.foot, clip = `${prefix}-screen`;
  const kids: DrawNode[] = [
    { tag: 'clipPath', attrs: { id: clip }, kids: kind === 'computer' ? [rect(a.side, a.top - a.inner, frame.width, frame.height + a.inner, a.inner, '#000000')] : [rect(a.side, a.top, frame.width, frame.height, a.inner, '#000000')] },
    kind === 'computer' ? rect(0.5, 0.5, width - 1, height - 1, a.corner, '#eceef2', { stroke: '#c9cdd6', 'stroke-width': 1 }) : rect(0, 0, width, height, a.corner, '#15171c'),
    { tag: 'g', attrs: { 'clip-path': `url(#${clip})` }, kids: [{ ...screen, attrs: { ...screen.attrs, x: a.side, y: a.top } }] },
  ];
  if (kind === 'phone') kids.push(rect(width / 2 - 62, a.top + 11, 124, 36, 18, '#000000')); // 출처: the island of an iPhone, about 126 x 37 points
  if (kind === 'computer') ['#ff5f57', '#febc2e', '#28c840'].forEach((fill, i) => kids.push({ tag: 'circle', attrs: { cx: 20 + i * 20, cy: a.top / 2, r: 6, fill } }));
  return { node: { tag: 'svg', attrs: { xmlns: 'http://www.w3.org/2000/svg', width, height, viewBox: `0 0 ${width} ${height}` }, kids }, width, height };
}

export interface SheetWish { readonly body?: boolean; readonly names?: boolean; readonly ground?: string }
/** Several frames on one sheet, side by side in rows, each with its name above. */
export function drawSheet(board: DesignBoard, frames: readonly DesignFrame[], { body = false, names = true, ground = '#eef0f4' }: SheetWish = {}): Drawn {
  const drawn = frames.map((frame) => ({ frame, ...inDevice(board, frame, body) }));
  const tallest = Math.max(1, ...drawn.map((d) => d.height)), gap = Math.round(Math.max(48, tallest * 0.07)), size = Math.round(Math.max(18, tallest * 0.024)), head = names ? Math.round(size * 2) : 0; // not-policy: air and names that can be read when the whole sheet is seen
  // As many in a row as make the sheet about as wide as a page is: never one long strip.
  const area = drawn.reduce((sum, d) => sum + (d.width + gap) * (d.height + head + gap), 0), most = Math.max(...drawn.map((d) => d.width), Math.sqrt(area * 2.2)); // not-policy: about two to one, as a slide
  const rows: (typeof drawn)[] = [];
  let used = Infinity;
  for (const d of drawn) { if (used + d.width > most) { rows.push([]); used = 0; } rows.at(-1)!.push(d); used += d.width + gap; }
  const kids: DrawNode[] = [];
  let y = gap, width = 0;
  for (const row of rows) {
    let x = gap;
    for (const d of row) {
      if (names) kids.push({ tag: 'text', text: d.frame.title, attrs: { x, y: y + size, fill: '#3b4252', 'font-family': fontStack('Pretendard'), 'font-size': size, 'font-weight': 600 } });
      kids.push({ ...d.node, attrs: { ...d.node.attrs, x, y: y + head } });
      x += d.width + gap;
    }
    width = Math.max(width, x);
    y += head + Math.max(...row.map((d) => d.height)) + gap;
  }
  return { node: { tag: 'svg', attrs: { xmlns: 'http://www.w3.org/2000/svg', width, height: y, viewBox: `0 0 ${width} ${y}` }, kids: [rect(0, 0, width, y, 0, ground), ...kids] }, width, height: y };
}
export const drawnSvg = (drawn: Drawn): string => drawText(drawn.node);
