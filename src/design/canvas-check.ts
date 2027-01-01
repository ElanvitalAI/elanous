/**
 * DESIGN-CANVAS-CHECK — what a person would trip over in a drawing, found while it is still a drawing: words that can hardly be read, words
 * under something else, words that leave their box or the screen, buttons too small for a finger. Every finding names its layer, and where one
 * step repairs it, carries that step (canvas-ops.ts), so the page, `eln design check` and the assistant repair it the same way.
 * Only what is on the board is measured; words on a photo or a drawing are counted as not measured, never as good.
 */
import { measureContrast, WCAG_NORMAL_TEXT_CONTRAST_RATIO } from '../theme/contrast.js';
import { applyCanvasOps, CanvasOpRefused, type CanvasOp } from './canvas-ops.js';
import { asRead, boardColours } from './colour-kit.js';
import type { DesignBoard, DesignFrame, DesignLayer } from './design-model.js';
import { linesOf, wordsWidth, type Lettering } from './free-canvas.js';
import { layerPaint, type LayerPaint } from './layer-style-edit.js';

export type DrawingFaultKind = 'contrast' | 'covered' | 'overlap' | 'off-screen' | 'too-long' | 'small-target' | 'small-words';
export interface DrawingFault {
  readonly kind: DrawingFaultKind; readonly frame: string; readonly layer: string; readonly name: string;
  /** What was measured and what is needed, as short numbers (or the name of the other layer). */
  readonly is: string; readonly needs?: string; readonly other?: string; readonly fix?: readonly CanvasOp[];
}
export interface DrawingCheck { readonly frame: string; readonly faults: readonly DrawingFault[]; /** Words on a photo or a drawing, or inside something turned. */ readonly unmeasured: number }

const LARGE_CONTRAST = 3; // 출처: WCAG 2.2 SC 1.4.3, large text
const LARGE = 24, LARGE_BOLD = 18.66; // 출처: WCAG 2.2 «large scale»: 18 pt, or 14 pt bold
const FINGER = 44; // 출처: Apple HIG, smallest touch target in points
const POINTER = 24; // 출처: WCAG 2.2 SC 2.5.8, smallest target with a mouse
const SMALLEST_WORDS = 11; // 출처: DESIGN.md «11 px is the smallest text there is»
const APART = 8; // 출처: DESIGN.md, the smallest step between two things
const EDGE = 24; // not-policy: what stands this near the side of its card belongs to that side
const NEAR = 1; // not-policy: a rounding of one pixel is no fault

interface Box { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
interface Item { readonly layer: DesignLayer; readonly box: Box; readonly paint: LayerPaint; readonly parent?: string; readonly alpha: number; readonly turned: boolean; readonly inside: readonly string[] }
type Ground = { readonly colours: readonly string[] } | 'picture';

/** Every shown layer in the order it is painted, on the frame's own coordinates. */
function painted(board: DesignBoard, frame: DesignFrame): readonly Item[] {
  const out: Item[] = [];
  const walk = (layers: readonly DesignLayer[], x: number, y: number, alpha: number, turned: boolean, inside: readonly string[]): void => {
    for (const layer of layers) {
      if (layer.hidden || !layer.at) continue;
      const box = { x: x + layer.at.x, y: y + layer.at.y, w: layer.at.w, h: layer.at.h }, a = alpha * (layer.style?.opacity ?? 1), t = turned || Boolean(layer.at.rotate);
      out.push({ layer, box, paint: layerPaint(board, layer), ...(inside.length ? { parent: inside.at(-1)! } : {}), alpha: a, turned: t, inside });
      walk(layer.children ?? [], box.x, box.y, a, t, [...inside, layer.id]);
    }
  };
  walk(frame.layers, 0, 0, 1, false, []);
  return out;
}

const six = (hex: string): string => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex.slice(0, 7));
const alphaOf = (hex: string): number => (hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1);
function over(top: string, alpha: number, under: string): string {
  const a = six(top), b = six(under), part = (hex: string, i: number): number => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(part(a, i) * alpha + part(b, i) * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
}
const isHex = (value: string | null | undefined): value is string => Boolean(value && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(value));
const holds = (box: Box, x: number, y: number): boolean => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
const isPicture = (layer: DesignLayer): boolean => Boolean(layer.shape || (layer.kind === 'image' && layer.imageSrc));

const faceOf = (layer: DesignLayer, paint: Item['paint']): Lettering => ({ weight: paint.fontWeight, family: paint.fontFamily, ...(layer.style?.letterSpacing ? { spacing: layer.style.letterSpacing } : {}) });
/** Where the words of a layer really stand, line by line together: the box of a text is often wider than its words. */
function wordsBox({ layer, box, paint }: Item): { readonly box: Box; readonly lines: number; readonly longest: number } | null {
  if (!paint.text?.trim()) return null;
  const s = layer.style ?? {}, [py, px] = s.padding ?? [0, 0], face = faceOf(layer, paint), lines = linesOf(layer, paint.text, box.w - px * 2, paint.fontSize, face);
  const longest = Math.max(...lines.map((line) => wordsWidth(line, paint.fontSize, face)));
  const h = lines.length * paint.lineHeight, middle = layer.kind === 'button', align = s.align ?? (middle ? 'center' : 'left');
  const x = align === 'center' ? (box.w - longest) / 2 : align === 'right' ? box.w - px - longest : px;
  return { box: { x: box.x + x, y: box.y + (middle ? (box.h - h) / 2 : py), w: longest, h }, lines: lines.length, longest };
}

/** What lies under one point below the layer at `index`; a gradient answers both of its ends. */
function groundAt(items: readonly Item[], index: number, frame: DesignFrame, board: DesignBoard, x: number, y: number): Ground {
  const above: { colour: string; alpha: number }[] = [];
  const settle = (ends: readonly string[]): Ground => ({ colours: ends.map((end) => above.reduceRight((under, top) => over(top.colour, top.alpha, under), end)) });
  for (let i = index; i >= 0; i -= 1) {
    const { layer, box, paint, alpha } = items[i]!;
    if (!holds(box, x, y)) continue;
    if (i !== index && isPicture(layer)) return 'picture';
    const gradient = layer.style?.gradient;
    if (gradient) return alpha > 0.98 ? settle([gradient.from, gradient.to]) : 'picture';
    if (!paint.fill) continue;
    if (!isHex(paint.fill)) return 'picture';
    const a = alphaOf(paint.fill) * alpha;
    if (a > 0.98) return settle([paint.fill]);
    if (a > 0) above.push({ colour: paint.fill, alpha: a });
  }
  if (frame.gradient) return settle([frame.gradient.from, frame.gradient.to]);
  const own = frame.fill ?? board.themeTokens['--bg'] ?? '#ffffff';
  return isHex(own) ? settle([own]) : 'picture';
}

const short = (n: number): string => String(Math.round(n * 10) / 10);

export function checkDrawing(board: DesignBoard, frameId: string): DrawingCheck {
  const frame = board.frames.find((f) => f.id === frameId);
  if (!frame) return { frame: frameId, faults: [], unmeasured: 0 };
  const items = painted(board, frame), faults: DrawingFault[] = [], words: { item: Item; box: Box }[] = [];
  const small = frame.device === 'mobile' ? FINGER : POINTER;
  const weak: { readonly fault: number; readonly item: Item; readonly ink: string; readonly reads: (colour: string) => boolean }[] = [];
  let unmeasured = 0;
  type Rest = Pick<DrawingFault, 'is' | 'needs' | 'other'>;
  const say = (item: Item, kind: DrawingFaultKind, rest: Rest, fix: readonly CanvasOp[] = []): void => {
    faults.push({ kind, frame: frame.id, layer: item.layer.id, name: item.layer.name, ...rest, ...(fix.length && !item.layer.locked ? { fix } : {}) });
  };
  type Change = Omit<Extract<CanvasOp, { op: 'set-layer' }>, 'op' | 'frame' | 'layer'>;
  const set = (item: Item, change: Change): readonly CanvasOp[] => [{ op: 'set-layer', frame: frame.id, layer: item.layer.id, ...change }];

  items.forEach((item, index) => {
    const { layer, box, paint } = item, at = layer.at!, control = layer.kind === 'button' || layer.kind === 'input', told = wordsBox(item);
    if (!told && !control) return;
    if (item.turned) { if (told) unmeasured += 1; return; }
    if (control && Math.min(box.w, box.h) < small - NEAR) {
      const to = grownFrom(items, item, frame, Math.max(at.w, small), Math.max(at.h, small));
      say(item, 'small-target', { is: `${short(box.w)}×${short(box.h)}`, needs: `${small}×${small}` }, to ? set(item, { at: { x: at.x + to.x - box.x, y: at.y + to.y - box.y, w: to.w, h: to.h },
        ...((layer.style?.radius ?? 0) >= Math.min(at.w, at.h) / 2 ? { style: { radius: Math.min(to.w, to.h) / 2 } } : {}) }) : []); // a round button stays round
    }
    const shown = told && !control ? told.box : box;
    const left = -shown.x, right = shown.x + shown.w - frame.width, top = -shown.y, bottom = shown.y + shown.h - frame.height;
    if (Math.max(left, right, top, bottom) > NEAR) {
      // Down is the way a page goes on: the frame grows. To the side the words come in; what is wider than the screen is left to the person.
      const onlyDown = bottom > NEAR && Math.max(left, right, top) <= NEAR;
      const fix: readonly CanvasOp[] = onlyDown ? [{ op: 'set-frame', frame: frame.id, height: Math.ceil(shown.y + shown.h + 24) }] // not-policy: room under the last line
        : shown.w > frame.width ? [] : set(item, { at: { x: at.x + (left > 0 ? left : right > 0 ? -right : 0), y: at.y + (top > 0 ? top : 0) } });
      say(item, 'off-screen', { is: short(Math.max(left, right, top, bottom)) }, fix);
    }
    if (!told) return;
    words.push({ item, box: told.box });
    if (paint.fontSize < SMALLEST_WORDS) {
      const face = (layer.style?.font ?? 'Pretendard Regular').replace(/\s*\d+(?:\.\d+)?\s*$/u, '');
      say(item, 'small-words', { is: short(paint.fontSize), needs: String(SMALLEST_WORDS) }, set(item, { style: { font: `${face} ${SMALLEST_WORDS}` } }));
    }
    if (control) {
      const one = wordsWidth(paint.text!, paint.fontSize, faceOf(layer, paint)), room = box.w - (paint.text!.length > 2 ? 16 : 0); // not-policy: words that touch the edge of a button look cut, a sign like × does not
      if (told.lines > 1 || told.longest > room) say(item, 'too-long', { is: short(one), needs: short(room) }, set(item, { at: { w: Math.ceil(one + 32) } })); // not-policy: 16 px on each side
    } else {
      const tall = told.lines * paint.lineHeight, wide = told.longest > box.w + paint.fontSize;
      if (wide || tall > box.h + paint.lineHeight * 0.4) say(item, 'too-long', wide ? { is: short(told.longest), needs: short(box.w) } : { is: short(tall), needs: short(box.h) }, // not-policy: the air under a last line is no fault
        set(item, { at: { h: Math.max(at.h, Math.ceil(tall)), ...(wide ? { w: Math.ceil(told.longest) } : {}) } }));
    }
    // At the start, the middle and the end of the first line: words can run from a card onto the ground.
    const y = told.box.y + Math.min(told.box.h, paint.lineHeight) / 2, points = [0.05, 0.5, 0.95].map((part) => told.box.x + told.box.w * part);
    const hides = (o: Item): boolean => !o.inside.includes(layer.id) && !o.layer.shape && (isPicture(o.layer) || Boolean(o.layer.style?.gradient) || (isHex(o.paint.fill) && alphaOf(o.paint.fill) * o.alpha > 0.5));
    const later = items.slice(index + 1), cover = points.map((x) => later.find((o) => holds(o.box, x, y) && hides(o))).find(Boolean);
    if (cover) {
      say(item, 'covered', { is: cover.layer.name, other: cover.layer.id }, cover.parent === item.parent ? [{ op: 'order-layer', frame: frame.id, layer: layer.id, to: 'front' }] : []);
      return;
    }
    const grounds = points.map((x) => groundAt(items, index, frame, board, x, y));
    if (grounds.includes('picture') || !isHex(paint.color)) { unmeasured += 1; return; }
    const large = paint.fontSize >= LARGE || (paint.fontSize >= LARGE_BOLD && paint.fontWeight >= 700), need = large ? LARGE_CONTRAST : WCAG_NORMAL_TEXT_CONTRAST_RATIO; // 출처: CSS «bold» is 700
    const under = [...new Set(grounds.flatMap((g) => (g === 'picture' ? [] : g.colours)))], ink = alphaOf(paint.color) * item.alpha;
    const worst = (colour: string): number => Math.min(...under.map((g) => measureContrast(over(colour, ink, g), g) ?? 21)); // 출처: WCAG, 21 : 1 is the most there is
    const ratio = worst(paint.color);
    if (ratio >= need) return;
    weak.push({ fault: faults.length, item, ink: six(paint.color).toLowerCase(), reads: (colour) => worst(colour) >= need });
    say(item, 'contrast', { is: (Math.floor(ratio * 10) / 10).toFixed(1), needs: String(need) });
  });

  // The ground is the colour a person chose, so the words change: weak grey or tinted words get deeper or lighter in their own hue, white words on a
  // colour take the dark the drawing already writes in. One colour becomes one colour in every place where it was too weak.
  const written = weak.length ? boardColours({ ...board, frames: [frame] }).map((spot) => spot.hex.slice(0, 7)).filter((hex) => items.some((i) => i.paint.text && isHex(i.paint.color) && six(i.paint.color).toLowerCase() === hex.toLowerCase())) : [];
  for (const ink of new Set(weak.map((one) => one.ink))) {
    const same = weak.filter((one) => one.ink === ink), pale = (measureContrast(ink, '#000000') ?? 0) > 18, all = (some: typeof weak) => (colour: string): boolean => some.every((one) => one.reads(colour)); // not-policy: nearly white
    const next = (some: typeof weak): string | null => (pale ? [...written, '#171717', '#000000'].find(all(some)) : undefined) ?? asRead(ink, all(some)) ?? ['#171717', '#ffffff', '#000000'].find(all(some)) ?? null;
    const together = next(same);
    for (const one of same) {
      const colour = together ?? next([one]), places = (together ? same : [one]).filter((o) => !o.item.layer.locked);
      if (colour && !one.item.layer.locked) faults[one.fault] = { ...faults[one.fault]!, fix: places.flatMap((o) => set(o.item, { style: { color: colour } })) };
    }
  }

  const letters = (box: Box): Box => ({ ...box, y: box.y + box.h * 0.2, h: box.h * 0.6 }); // not-policy: the letters without the air of their line
  for (let i = 0; i < words.length; i += 1) for (let k = i + 1; k < words.length; k += 1) {
    const a = letters(words[i]!.box), b = letters(words[k]!.box), first = words[i]!.item.layer, second = words[k]!.item;
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w <= 4 || h <= 2 || w * h <= 0.1 * Math.min(a.w * a.h, b.w * b.h)) continue; // not-policy: two letters that touch are no fault
    if (!faults.some((f) => f.kind === 'covered' && (f.layer === first.id || f.layer === second.layer.id))) say(second, 'overlap', { is: first.name, other: first.id });
  }
  // A button on somebody else's words. Words laid into a field on purpose are its own.
  for (const item of items) {
    if ((item.layer.kind !== 'button' && item.layer.kind !== 'input') || item.turned) continue;
    for (const word of words) {
      const a = letters(word.box), b = item.box, own = word.item.layer.id === item.layer.id || word.item.inside.includes(item.layer.id) || item.inside.includes(word.item.layer.id);
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y), within = w >= a.w - NEAR && h >= a.h - NEAR;
      if (own || w <= 4 || h <= 2 || (within && items.indexOf(word.item) > items.indexOf(item)) || faults.some((f) => (f.kind === 'covered' || f.kind === 'overlap') && f.layer === word.item.layer.id)) continue; // not-policy: letters that touch are no fault
      say(item, 'overlap', { is: word.item.layer.name, other: word.item.layer.id });
    }
  }
  return { frame: frame.id, faults, unmeasured };
}

/** Where a small button grows to: it keeps the side of its card it stands at, and stays clear of what stands beside it. Null: no room, a person decides. */
function grownFrom(items: readonly Item[], item: Item, frame: DesignFrame, w: number, h: number): Box | null {
  const { box } = item, card = items.find((o) => o.layer.id === item.parent)?.box ?? { x: 0, y: 0, w: frame.width, h: frame.height };
  const beside = items.filter((o) => o !== item && !o.inside.includes(item.layer.id) && !item.inside.includes(o.layer.id)).flatMap((o) => (o.layer.kind === 'button' || o.layer.kind === 'input' ? [o.box] : wordsBox(o)?.box ?? []));
  const away = (a: Box, b: Box): number => Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);
  const ways = (at: number, size: number, to: number, start: number, room: number): readonly number[] => {
    const before = at - start, after = start + room - at - size, first = at, last = at + size - to, middle = at - (to - size) / 2;
    return Math.min(before, after) >= EDGE ? [middle, first, last] : after < before ? [last, middle, first] : [first, middle, last];
  };
  for (const y of ways(box.y, box.h, h, card.y, card.h)) for (const x of ways(box.x, box.w, w, card.x, card.w)) {
    const to = { x, y, w, h };
    if (x < card.x - NEAR || y < card.y - NEAR || x + w > card.x + card.w + NEAR || y + h > card.y + card.h + NEAR) continue;
    if (beside.every((other) => away(to, other) >= Math.min(APART, Math.max(0, away(box, other))))) return to;
  }
  return null;
}

const mark = (f: DrawingFault): string => `${f.frame} ${f.kind} ${f.layer}`;
const TURNS = 3; // not-policy: a repair can bring out what it hid (words that are readable now and too long); then it is done or left
/**
 * The steps that repair these findings at once. Each repair is tried on a copy and checked again: one that would make a new finding is left
 * out, so a person never gets a new fault for an old one.
 */
export function repairs(board: DesignBoard, faults: readonly DrawingFault[]): readonly CanvasOp[] {
  const out: CanvasOp[] = [], frames = [...new Set(faults.map((f) => f.frame))], wanted = new Set(faults.map(mark)), left = new Set<string>();
  const look = (b: DesignBoard): readonly DrawingFault[] => frames.flatMap((id) => checkDrawing(b, id).faults);
  let now = board, open = look(board);
  for (let turn = 0; turn < TURNS; turn += 1) {
    const before = out.length;
    for (const { key } of open.map((f) => ({ key: mark(f) }))) {
      const fault = open.find((f) => mark(f) === key);
      if (!fault?.fix || !wanted.has(key) || left.has(key)) continue;
      const were = new Set(open.map(mark));
      try {
        const next = applyCanvasOps(now, fault.fix, now.updatedAt).board, then = look(next);
        if (then.some((f) => mark(f) === key || !were.has(mark(f)))) { left.add(key); continue; }
        out.push(...fault.fix); now = next; open = then;
      } catch (error) { if (!(error instanceof CanvasOpRefused)) throw error; left.add(key); }
    }
    if (out.length === before) break;
    left.clear();
  }
  return out;
}

/** The findings as lines for a terminal or a conversation. */
export function describeCheck(board: DesignBoard, checks: readonly DrawingCheck[]): string {
  const says: Readonly<Record<DrawingFaultKind, (f: DrawingFault) => string>> = {
    contrast: (f) => `hard to read, contrast ${f.is} : 1, ${f.needs} is needed`,
    covered: (f) => `lies under «${f.is}»`,
    overlap: (f) => `stands on the words of «${f.is}»`,
    'off-screen': (f) => `leaves the screen by ${f.is} px`,
    'too-long': (f) => `its words need ${f.is} px, there are ${f.needs}`,
    'small-target': (f) => `${f.is} is too small to press, ${f.needs} is needed`,
    'small-words': (f) => `letters of ${f.is} px, ${f.needs} is the smallest`,
  };
  return checks.map((check) => [
    `# ${check.frame} · ${board.frames.find((f) => f.id === check.frame)?.title ?? ''}: ${check.faults.length || 'nothing'} found${check.unmeasured ? `, ${check.unmeasured} not measured (words on a picture)` : ''}`,
    ...check.faults.map((f) => `- ${f.layer} «${f.name}» ${says[f.kind](f)}${f.fix ? ' · --fix repairs it' : ''}`),
  ].join('\n')).join('\n');
}
