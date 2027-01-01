// DOCS-EXCALIDRAW-BY-WORDS — steps that change a drawing. The AI says what to add, move or name; this code makes the elements, so a file stays a valid
// drawing and everything a step does not name stays as it was. Used by the program (a file) and by the page (the open drawing), therefore no imports.

export type DrawingThing = Readonly<Record<string, unknown>> & { readonly id: string; readonly type: string };
export type Side = 'right' | 'left' | 'below' | 'above';
/** An end of an arrow that points at a place, for example on a photo. */
export interface DrawingPlace { readonly x: number; readonly y: number }
export type DrawingOp =
  | { readonly op: 'add-box'; readonly id: string; readonly label?: string; readonly shape?: 'rectangle' | 'ellipse' | 'diamond'; readonly color?: string; readonly beside?: string; readonly side?: Side; readonly x?: number; readonly y?: number; readonly width?: number; readonly height?: number }
  | { readonly op: 'add-text'; readonly id: string; readonly text: string; readonly color?: string; readonly beside?: string; readonly side?: Side; readonly x?: number; readonly y?: number }
  | { readonly op: 'add-arrow'; readonly id?: string; readonly from: string | DrawingPlace; readonly to: string | DrawingPlace; readonly label?: string; readonly color?: string; readonly dashed?: boolean }
  | { readonly op: 'move'; readonly id: string; readonly beside?: string; readonly side?: Side; readonly x?: number; readonly y?: number }
  | { readonly op: 'set'; readonly id: string; readonly label?: string; readonly color?: string }
  | { readonly op: 'remove'; readonly id: string }
  | { readonly op: 'group'; readonly ids: readonly string[] };
export interface DrawingChange {
  readonly elements: readonly DrawingThing[];
  /** What was made, as [name in the step, name in the drawing]. */
  readonly made: readonly (readonly [string, string])[];
  /** Steps that could not be done. The others were. */
  readonly refused: readonly { readonly step: number; readonly op: string; readonly why: 'missing' | 'locked' | 'not-understood'; readonly id?: string }[];
}
export interface DrawingTools {
  /** Width of one line of text. Without a canvas it is estimated. */
  readonly measure?: (line: string, fontSize: number, fontFamily: number) => number;
  readonly now?: number;
  readonly random?: () => number;
}

const GRID = 20; // not-policy: the squares new boxes stand on
const APART = 120; // not-policy: room for an arrow and its word between two boxes
const BETWEEN = 40; // not-policy: room between boxes side by side
const FONT = { size: 20, family: 5, line: 1.25 } as const; // not-policy: how the drawing package writes by itself (5 = its hand letters)
const BEND = 60; // not-policy: a second arrow between two boxes goes round the first
const GAP = 4; // not-policy: an arrow ends just before the box
const LABEL_MOST = 400; // not-policy: one label
const LINE_MOST = 240; // not-policy: a longer label is broken into lines
const SEARCH_MOST = 400; // not-policy: ends the search for a free place
/** Colours by name, those of the package: the line and a light filling. */
const COLORS: Readonly<Record<string, readonly [string, string]>> = {
  black: ['#1e1e1e', 'transparent'], gray: ['#1e1e1e', '#e9ecef'], red: ['#e03131', '#ffc9c9'], orange: ['#f08c00', '#ffec99'], yellow: ['#f08c00', '#ffec99'],
  green: ['#2f9e44', '#b2f2bb'], blue: ['#1971c2', '#a5d8ff'], purple: ['#9c36b5', '#eebefa'],
};
export const DRAWING_COLORS = Object.keys(COLORS);
const BOXES = new Set(['rectangle', 'ellipse', 'diamond']);

type Rect = { x: number; y: number; width: number; height: number };
type Draft = Record<string, unknown> & { id: string; type: string };
const number = (value: unknown, or = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : or);
const rect = (one: DrawingThing): Rect => {
  const x = number(one.x), y = number(one.y), points = Array.isArray(one.points) ? one.points as readonly (readonly [number, number])[] : null;
  if (!points?.length) return { x, y, width: Math.abs(number(one.width)), height: Math.abs(number(one.height)) };
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), left = Math.min(...xs), top = Math.min(...ys);
  return { x: x + left, y: y + top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
};
const grid = (value: number): number => Math.round(value / GRID) * GRID;
/** Two squares at a time, so that the middle of a box is on the squares too and boxes line up. */
const even = (value: number): number => Math.ceil(value / (2 * GRID)) * 2 * GRID;
const meet = (a: Rect, b: Rect, room: number): boolean =>
  a.x < b.x + b.width + room && b.x < a.x + a.width + room && a.y < b.y + b.height + room && b.y < a.y + a.height + room;
const wide = (line: string, size: number): number => [...line].reduce((sum, letter) => sum + (/[ᄀ-ᇿ㄰-㆏가-힣　-〿一-鿿぀-ヿ]/u.test(letter) ? 0.95 : 0.58), 0) * size;
const isBound = (value: unknown): value is { id: string; type: string } => typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string';

/** Where a line from the middle of `from` towards the middle of `to` leaves `from`. */
function edge(from: DrawingThing, to: Rect): { x: number; y: number } {
  const a = rect(from), cx = a.x + a.width / 2, cy = a.y + a.height / 2, dx = to.x + to.width / 2 - cx, dy = to.y + to.height / 2 - cy, long = Math.hypot(dx, dy);
  if (!long) return { x: cx + a.width / 2, y: cy };
  const w = a.width / 2 || 1, h = a.height / 2 || 1;
  const t = from.type === 'ellipse' ? 1 / Math.hypot(dx / w, dy / h) : from.type === 'diamond' ? 1 / (Math.abs(dx) / w + Math.abs(dy) / h) : 1 / Math.max(Math.abs(dx) / w, Math.abs(dy) / h);
  return { x: cx + dx * t + (dx / long) * GAP, y: cy + dy * t + (dy / long) * GAP };
}

export function applyDrawingOps(elements: readonly DrawingThing[], ops: readonly DrawingOp[], tools: DrawingTools = {}): DrawingChange {
  const { measure = wide, now = Date.now(), random = Math.random } = tools;
  const all: Draft[] = elements.map((one) => ({ ...one })), changed = new Set<string>(), names = new Map<string, string>();
  const made: [string, string][] = [], refused: { step: number; op: string; why: 'missing' | 'locked' | 'not-understood'; id?: string }[] = [];
  const dice = (): number => Math.floor(random() * 2 ** 31);
  const find = (id: unknown): Draft | undefined => (typeof id === 'string' ? all.find((one) => one.id === (names.get(id) ?? id) && one.isDeleted !== true) : undefined);
  const touch = (one: Draft): Draft => { changed.add(one.id); return one; };
  /** How the drawing looks already: a new box is drawn like the ones that are there. */
  const like = all.find((one) => BOXES.has(one.type) && one.isDeleted !== true), words = all.find((one) => one.type === 'text' && one.isDeleted !== true && one.containerId === like?.id) ?? all.find((one) => one.type === 'text' && one.isDeleted !== true);
  const fontSize = number(words?.fontSize, FONT.size), fontFamily = number(words?.fontFamily, FONT.family);
  const fresh = (name: unknown): string => {
    const wish = typeof name === 'string' && /^[\w-]{1,60}$/u.test(name) ? name : 'thing';
    let id = wish;
    for (let n = 2; all.some((one) => one.id === id); n += 1) id = `${wish}-${n}`;
    if (typeof name === 'string') { names.set(name, id); made.push([name, id]); }
    return id;
  };
  const element = (id: string, type: string, at: Rect, more: Record<string, unknown>): Draft => {
    const one: Draft = {
      id, type, ...at, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: number(like?.strokeWidth, 2), strokeStyle: 'solid',
      roughness: number(like?.roughness, 1), opacity: 100, groupIds: [], frameId: null, roundness: null, seed: dice(), version: 1, versionNonce: dice(), isDeleted: false,
      boundElements: null, updated: now, link: null, locked: false, ...more,
    };
    all.push(one);
    return one;
  };
  const broken = (text: string, size: number, family: number, most: number): string => text.split('\n').flatMap((line) => {
    const out: string[] = [];
    let row = '';
    for (const word of line.split(' ')) { const next = row ? `${row} ${word}` : word; if (row && measure(next, size, family) > most) { out.push(row); row = word; } else row = next; }
    return [...out, row];
  }).join('\n');
  const size = (text: string, font: number, family: number): { width: number; height: number } => {
    const lines = text.split('\n');
    return { width: Math.ceil(Math.max(...lines.map((line) => measure(line, font, family)))), height: lines.length * font * FONT.line };
  };
  const written = (text: string, more: Record<string, unknown>, at: Rect): Draft => element(fresh(undefined), 'text', at, {
    text, originalText: text.replace(/\n/gu, ' '), fontSize, fontFamily, textAlign: 'center', verticalAlign: 'middle', containerId: null, autoResize: true, lineHeight: FONT.line, ...more });
  const bind = (one: Draft, id: string, type: 'arrow' | 'text'): void => { const kept = Array.isArray(one.boundElements) ? one.boundElements.filter(isBound) : []; if (!kept.some((b) => b.id === id)) touch(one).boundElements = [...kept, { id, type }]; };
  const labelOf = (one: Draft): Draft | undefined => all.find((text) => text.type === 'text' && text.containerId === one.id && text.isDeleted !== true);
  const middle = (one: Draft): { x: number; y: number } => {
    const points = one.points as readonly (readonly [number, number])[] | undefined;
    if (!points) { const at = rect(one); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; }
    const half = points.length / 2, a = points[Math.ceil(half) - 1]!, b = points[Math.floor(half)]!;
    return { x: number(one.x) + (a[0] + b[0]) / 2, y: number(one.y) + (a[1] + b[1]) / 2 };
  };
  const centre = (one: Draft): void => { const text = labelOf(one), at = middle(one); if (text) Object.assign(touch(text), { x: at.x - number(text.width) / 2, y: at.y - number(text.height) / 2 }); };
  /** The ends of an arrow follow the boxes they are bound to. A bent arrow keeps its bends. */
  const follow = (arrow: Draft, moved?: { id: string; dx: number; dy: number }): void => {
    const start = find((arrow.startBinding as { elementId?: unknown } | null)?.elementId), end = find((arrow.endBinding as { elementId?: unknown } | null)?.elementId);
    const points = (arrow.points as readonly (readonly [number, number])[]).map(([x, y]) => [x + number(arrow.x), y + number(arrow.y)] as [number, number]), last = points.length - 1;
    if (points.length === 2 && start && end && start !== end) {
      const from = edge(start, rect(end)), to = edge(end, rect(start));
      points[0] = [from.x, from.y]; points[1] = [to.x, to.y];
    } else if (moved) {
      if (start?.id === moved.id) points[0] = [points[0]![0] + moved.dx, points[0]![1] + moved.dy];
      if (end?.id === moved.id) points[last] = [points[last]![0] + moved.dx, points[last]![1] + moved.dy];
    }
    const [x, y] = points[0]!, own = points.map(([px, py]) => [px - x, py - y] as [number, number]), xs = own.map((p) => p[0]), ys = own.map((p) => p[1]);
    Object.assign(touch(arrow), { x, y, points: own, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) });
    centre(arrow);
  };
  const arrowsOf = (id: string): Draft[] => all.filter((one) => one.type === 'arrow' && one.isDeleted !== true && Array.isArray(one.points)
    && [(one.startBinding as { elementId?: unknown } | null)?.elementId, (one.endBinding as { elementId?: unknown } | null)?.elementId].includes(id));
  /** What stands in the way of something new: everything but arrows, lines and the frame around. `on`: at a wished place one may draw on a picture. */
  const inTheWay = (not?: string, on = false): Rect[] => all.filter((one) => one.isDeleted !== true && !(on && one.type === 'image') && one.id !== not && one.containerId !== not && !['arrow', 'line', 'frame', 'magicframe'].includes(one.type)).map(rect);
  const free = (want: Rect, side: Side, not?: string, on = false): { x: number; y: number } => {
    const others = inTheWay(not, on), step = { right: [GRID, 0], left: [-GRID, 0], below: [0, GRID], above: [0, -GRID] }[side];
    const at = { ...want, x: grid(want.x), y: grid(want.y) };
    for (let n = 0; n < SEARCH_MOST && others.some((one) => meet(at, one, GRID - 1)); n += 1) { at.x += step[0]!; at.y += step[1]!; }
    return { x: at.x, y: at.y };
  };
  /** A place for things of these sizes: beside something, at a wished place, or under all that is there. Several stand in one row, the middle at the middle. */
  const places = (sizes: readonly { width: number; height: number }[], wish: { beside?: string; side?: Side; x?: number; y?: number }, not?: string, apart = APART): { x: number; y: number }[] | null => {
    const upright = wish.side !== 'below' && wish.side !== 'above', across = sizes.reduce((sum, one) => sum + (upright ? one.height : one.width), 0) + BETWEEN * (sizes.length - 1);
    const thick = Math.max(...sizes.map((one) => (upright ? one.width : one.height))), whole = upright ? { width: thick, height: across } : { width: across, height: thick };
    let at: { x: number; y: number }, side: Side = wish.side ?? 'right', on = false;
    if (wish.beside !== undefined) {
      const near = find(wish.beside);
      if (!near) return null;
      const n = rect(near), mx = n.x + n.width / 2 - whole.width / 2, my = n.y + n.height / 2 - whole.height / 2;
      at = side === 'right' ? { x: n.x + n.width + apart, y: my } : side === 'left' ? { x: n.x - apart - whole.width, y: my } : side === 'below' ? { x: mx, y: n.y + n.height + APART } : { x: mx, y: n.y - APART - whole.height };
    } else if (typeof wish.x === 'number' && typeof wish.y === 'number' && Number.isFinite(wish.x + wish.y)) { at = { x: wish.x, y: wish.y }; side = 'below'; on = true; } else {
      const others = inTheWay(not);
      at = others.length ? { x: Math.min(...others.map((one) => one.x)), y: Math.max(...others.map((one) => one.y + one.height)) + APART } : { x: 0, y: 0 };
      side = 'below';
    }
    let { x, y } = free({ ...at, ...whole }, side, not, on);
    return sizes.map((one) => {
      const own = { x, y };
      if (upright) y = grid(y + one.height + BETWEEN); else x = grid(x + one.width + BETWEEN);
      return own;
    });
  };
  const paint = (one: Draft, color: unknown): boolean => {
    const known = typeof color === 'string' ? COLORS[color] ?? (/^#[0-9a-f]{6}$/iu.test(color) ? [String(one.strokeColor), color] as const : null) : null;
    if (!known) return false;
    touch(one).strokeColor = known[0];
    if (BOXES.has(one.type)) one.backgroundColor = known[1];
    return true;
  };
  const boxSize = (label: string): { text: string; width: number; height: number } => {
    const text = broken(label.slice(0, LABEL_MOST), fontSize, fontFamily, LINE_MOST), at = size(text, fontSize, fontFamily);
    return { text, width: Math.max(120, even(at.width + 40)), height: Math.max(80, even(at.height + 30)) }; // not-policy: the box leaves room around its words
  };
  const move = (one: Draft, to: { x: number; y: number }): void => {
    const dx = to.x - rect(one).x, dy = to.y - rect(one).y;
    Object.assign(touch(one), { x: number(one.x) + dx, y: number(one.y) + dy });
    centre(one);
    for (const arrow of arrowsOf(one.id)) follow(arrow, { id: one.id, dx, dy });
  };
  const label = (one: Draft, said: string): void => {
    const own = one.type === 'text' ? one : labelOf(one), font = number(own?.fontSize, fontSize), family = number(own?.fontFamily, fontFamily);
    const text = broken(said.slice(0, LABEL_MOST), font, family, BOXES.has(one.type) ? Math.max(LINE_MOST, rect(one).width - 40) : LINE_MOST), at = size(text, font, family);
    if (own) Object.assign(touch(own), { text, originalText: said.slice(0, LABEL_MOST), width: at.width, height: at.height });
    else bind(one, written(text, { containerId: one.id }, { x: 0, y: 0, ...at }).id, 'text');
    if (one.type === 'text') return;
    if (BOXES.has(one.type)) {
      const room = one.type === 'rectangle' ? 1 : 1.5; // not-policy: in a round or pointed shape the words have less room
      const width = Math.max(number(one.width), Math.ceil((at.width * room + 20) / GRID) * GRID), height = Math.max(number(one.height), Math.ceil((at.height * room + 20) / GRID) * GRID);
      if (width !== one.width || height !== one.height) { Object.assign(touch(one), { x: number(one.x) - (width - number(one.width)) / 2, width, height }); for (const arrow of arrowsOf(one.id)) follow(arrow); }
    }
    centre(one);
  };

  // Boxes that go beside the same thing on the same side are placed together.
  const planned = new Map<number, { x: number; y: number }>();
  const plan = (step: number): { x: number; y: number } | null => {
    const known = planned.get(step);
    if (known) return known;
    const op = ops[step] as Extract<DrawingOp, { op: 'add-box' }>;
    const row = ops.flatMap((other, i) => (i >= step && other?.op === 'add-box' && !planned.has(i) && (i === step || (op.beside !== undefined && other.beside === op.beside && other.side === op.side)) ? [i] : []));
    // With a place and a size it goes exactly there: it may stand round something.
    if (op.beside === undefined && sized(op) && typeof op.x === 'number' && typeof op.y === 'number' && Number.isFinite(op.x + op.y)) return { x: op.x, y: op.y };
    // The word of an arrow between them needs its room.
    const names = row.map((i) => (ops[i] as { id?: unknown }).id), said = ops.flatMap((one) => (one?.op === 'add-arrow' && typeof one.label === 'string' && [one.from, one.to].includes(op.beside!) && names.some((id) => id === one.from || id === one.to) ? [measure(one.label, fontSize, fontFamily)] : []));
    const found = places(row.map((i) => shaped(ops[i] as Extract<DrawingOp, { op: 'add-box' }>)), op, undefined, Math.max(APART, even(Math.min(LINE_MOST, Math.max(0, ...said)) + APART / 2)));
    found?.forEach((at, i) => planned.set(row[i]!, at));
    return found?.[0] ?? null;
  };
  const sized = (op: Extract<DrawingOp, { op: 'add-box' }>): boolean => [op.width, op.height].every((one) => typeof one === 'number' && one >= 1 && one < 100_000); // not-policy: a size that can be drawn
  const shaped = (op: Extract<DrawingOp, { op: 'add-box' }>): { text: string; width: number; height: number } => {
    const at = boxSize(typeof op.label === 'string' ? op.label : '');
    if (sized(op)) return { text: at.text, width: op.width!, height: op.height! };
    return op.shape === 'diamond' || op.shape === 'ellipse' ? { text: at.text, width: even(at.width * 1.4), height: even(at.height * 1.4) } : at; // not-policy: a round or pointed shape needs more room for the same words
  };

  ops.forEach((op, step) => {
    const no = (why: 'missing' | 'locked' | 'not-understood', id?: unknown): void => { refused.push({ step: step + 1, op: String(op?.op), why, ...(typeof id === 'string' ? { id } : {}) }); };
    const own = (id: unknown): Draft | null => { const one = find(id); if (!one) { no('missing', id); return null; } if (one.locked === true) { no('locked', id); return null; } return one; };
    switch (op?.op) {
      case 'add-box': {
        const at = plan(step), look = shaped(op);
        if (!at) { no('missing', op.beside); return; }
        const type = op.shape === 'ellipse' || op.shape === 'diamond' ? op.shape : 'rectangle';
        const box = element(fresh(op.id), type, { ...at, width: look.width, height: look.height }, { roundness: type === 'ellipse' ? null : { type: type === 'rectangle' ? 3 : 2 } });
        if (op.color !== undefined) paint(box, op.color);
        if (sized(op) && !look.text) box.backgroundColor = 'transparent'; // it goes round something: what is inside stays seen
        if (look.text) { const words = size(look.text, fontSize, fontFamily); bind(box, written(look.text, { containerId: box.id, originalText: String(op.label).slice(0, LABEL_MOST) }, { x: 0, y: 0, ...words }).id, 'text'); centre(box); }
        return;
      }
      case 'add-text': {
        if (typeof op.text !== 'string' || !op.text.trim()) { no('not-understood', op.id); return; }
        const text = broken(op.text.slice(0, LABEL_MOST), fontSize, fontFamily, LINE_MOST * 2), words = size(text, fontSize, fontFamily), at = places([words], op)?.[0];
        if (!at) { no('missing', op.beside); return; }
        const note = element(fresh(op.id), 'text', { ...at, ...words }, { text, originalText: op.text.slice(0, LABEL_MOST), fontSize, fontFamily, textAlign: 'left', verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: FONT.line });
        if (op.color !== undefined) paint(note, op.color);
        return;
      }
      case 'add-arrow': {
        const spot = (end: unknown): Rect | null => { const at = end as DrawingPlace | null; return typeof at === 'object' && at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y, width: 0, height: 0 } : null; };
        const here = spot(op.from), there = spot(op.to), from = here ? undefined : find(op.from), to = there ? undefined : find(op.to);
        if ((!from && !here) || (!to && !there)) { no('missing', from || here ? op.to : op.from); return; }
        if ((from && from === to) || [from, to].some((one) => one && ['arrow', 'line', 'freedraw'].includes(one.type))) { no('not-understood', op.id); return; }
        const already = from && to ? arrowsOf(from.id).filter((one) => arrowsOf(to.id).includes(one)).length : 0;
        const begin = from ? edge(from, there ?? rect(to!)) : here!, end = to ? edge(to, here ?? rect(from!)) : there!, wide = end.x - begin.x, high = end.y - begin.y;
        const arrow = element(fresh(op.id), 'arrow', { x: begin.x, y: begin.y, width: Math.abs(wide), height: Math.abs(high) }, {
          strokeStyle: op.dashed === true ? 'dashed' : 'solid', roundness: { type: 2 }, points: [[0, 0], [wide, high]], lastCommittedPoint: null, startArrowhead: null, endArrowhead: 'arrow', elbowed: false,
          startBinding: from ? { elementId: from.id, focus: 0, gap: GAP } : null, endBinding: to ? { elementId: to.id, focus: 0, gap: GAP } : null });
        for (const one of [from, to]) if (one) bind(one, arrow.id, 'arrow');
        if (already) {
          const [, [dx, dy]] = arrow.points as [number[], [number, number]], long = Math.hypot(dx, dy) || 1, off = BEND * already, middle = [dx / 2 - (dy / long) * off, dy / 2 + (dx / long) * off] as const;
          const xs = [0, middle[0], dx], ys = [0, middle[1], dy];
          Object.assign(arrow, { points: [[0, 0], [...middle], [dx, dy]], width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) });
        }
        if (typeof op.label === 'string' && op.label.trim()) label(arrow, op.label);
        if (op.color !== undefined) for (const one of [arrow, ...((arrow.boundElements ?? []) as { id: string }[]).map((word) => find(word.id))]) if (one) paint(one, op.color);
        return;
      }
      case 'move': {
        const one = own(op.id);
        if (!one) return;
        if (one.type === 'arrow' || (op.beside === undefined && (typeof op.x !== 'number' || typeof op.y !== 'number'))) { no('not-understood', op.id); return; }
        const at = places([rect(one)], op, one.id)?.[0];
        if (!at) { no('missing', op.beside); return; }
        move(one, at);
        return;
      }
      case 'set': {
        const one = own(op.id);
        if (!one) return;
        const painted = op.color === undefined || paint(one, op.color), named = typeof op.label === 'string' && op.label.trim() !== '' && (one.type === 'text' || one.type === 'arrow' || BOXES.has(one.type));
        if (named) label(one, op.label!);
        if (!painted || (op.label !== undefined && !named) || (op.label === undefined && op.color === undefined)) no('not-understood', op.id);
        return;
      }
      case 'remove': {
        const one = own(op.id);
        if (!one) return;
        const gone = new Set([one.id, ...(labelOf(one) ? [labelOf(one)!.id] : [])]);
        for (const other of all) {
          if (gone.has(other.id)) continue;
          for (const end of ['startBinding', 'endBinding'] as const) if (gone.has(String((other[end] as { elementId?: unknown } | null | undefined)?.elementId))) touch(other)[end] = null;
          if (Array.isArray(other.boundElements) && other.boundElements.some((b) => isBound(b) && gone.has(b.id))) touch(other).boundElements = other.boundElements.filter((b) => !isBound(b) || !gone.has(b.id));
        }
        for (const id of gone) all.splice(all.findIndex((other) => other.id === id), 1);
        return;
      }
      case 'group': {
        const some = Array.isArray(op.ids) ? op.ids.map((id) => [id, find(id)] as const) : [], lost = some.find(([, one]) => !one);
        if (lost || some.length < 2) { no(lost ? 'missing' : 'not-understood', lost?.[0]); return; }
        const id = `group-${dice().toString(36)}`;
        for (const [, one] of some) for (const each of [one!, labelOf(one!)]) if (each) touch(each).groupIds = [...(Array.isArray(each.groupIds) ? each.groupIds : []), id];
        return;
      }
      default: no('not-understood');
    }
  });
  const before = new Set(elements.map((one) => one.id));
  for (const one of all) if (changed.has(one.id) && before.has(one.id)) Object.assign(one, { version: number(one.version) + 1, versionNonce: dice(), updated: now });
  const old = new Map(elements.map((one) => [one.id, one]));
  return { elements: all.map((one) => (changed.has(one.id) ? one : old.get(one.id) ?? one)), made, refused };
}

const SHOWN_MOST = 400; // not-policy: how many things of a large drawing are told one by one
/** The drawing as short lines: names, places and arrows. */
export function describeDrawing(elements: readonly DrawingThing[]): string {
  const there = elements.filter((one) => one.isDeleted !== true), label = (id: string): string => String(there.find((one) => one.containerId === id && one.type === 'text')?.text ?? '').replace(/\s+/gu, ' ');
  const strokes = there.filter((one) => one.type === 'freedraw');
  const rows = there.filter((one) => !(one.type === 'text' && one.containerId)).map((one) => {
    const at = rect(one), place = `${Math.round(at.x)},${Math.round(at.y)} ${Math.round(at.width)}x${Math.round(at.height)}`, id = JSON.stringify(one.id);
    if (one.type === 'text') return `${id} text ${JSON.stringify(String(one.text ?? '').slice(0, 200))} at ${place}`; // not-policy: enough to know it
    if (one.type === 'arrow') {
      const ends = [one.startBinding, one.endBinding].map((end) => (end as { elementId?: string } | null)?.elementId);
      const names = ends.map((end) => end ? label(end) || end : 'unbound');
      return `${id} arrow from ${JSON.stringify(ends[0] ?? null)} to ${JSON.stringify(ends[1] ?? null)} (${JSON.stringify(names[0])} → ${JSON.stringify(names[1])})${label(one.id) ? ` ${JSON.stringify(label(one.id))}` : ''}`;
    }
    const said = label(one.id) || (typeof one.name === 'string' ? one.name : '');
    const groups = Array.isArray(one.groupIds) && one.groupIds.length ? ` groups ${JSON.stringify(one.groupIds)}` : '';
    return `${id} ${one.type}${said ? ` ${JSON.stringify(said)}` : ''} at ${place}${groups}${one.locked === true ? ' locked' : ''}`;
  });
  return rows.length ? [...(strokes.length ? [`Free strokes: ${strokes.length}`] : []), ...rows.slice(0, SHOWN_MOST), ...(rows.length > SHOWN_MOST ? [`and ${rows.length - SHOWN_MOST} more`] : [])].join('\n') : '(empty)';
}

/** The things of a drawing file; null when the text is no drawing (it is then never written). An empty file is a new drawing. */
export function drawingThings(text: string): readonly DrawingThing[] | null {
  if (!text.trim()) return [];
  let raw: { type?: unknown; elements?: unknown } | null;
  try { raw = JSON.parse(text) as typeof raw; } catch { return null; }
  const things = raw?.type === 'excalidraw' && Array.isArray(raw.elements) ? raw.elements as DrawingThing[] : null;
  return things?.every((one) => typeof one?.id === 'string' && typeof one.type === 'string') ? things : null;
}
/** The file with these things; everything else in it, its indent and its last line stay. */
export function drawingText(text: string, elements: readonly DrawingThing[]): string {
  const raw = text.trim() ? JSON.parse(text) as Record<string, unknown> : { type: 'excalidraw', version: 2, source: 'elanous', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} };
  return `${JSON.stringify({ ...raw, elements }, null, text.trim() ? /\n( *)"/u.exec(text)?.[1]?.length ?? 0 : 2)}${text.trim() ? /\s*$/u.exec(text)![0] : '\n'}`;
}
