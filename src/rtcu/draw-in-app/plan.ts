// SKYDIVE-DRAWS-IN-AN-APP — a sentence becomes a drawing for another program. The AI chooses what stands where, with the steps of the chat's own sheet
// (excalidraw-ask.ts); this code turns them into places on one slide. Nothing is drawn here.
import pack from '../../../graphs/policies/computer-use.yaml';
import { askDrawing } from '../../design/docs/excalidraw-ask.js';
import { applyDrawingOps, type DrawingThing } from '../../design/docs/excalidraw-ops.js';

export interface DrawInAppPolicy {
  readonly app: string; readonly app_name: string; readonly keys: readonly string[]; readonly shape_buttons: readonly string[]; readonly text_buttons: readonly string[];
  readonly things_max: number; readonly label_max_chars: number; readonly open_wait_ms: number; readonly open_poll_ms: number; readonly settle_ms: number; readonly tries: number;
  readonly picture_max_edge: number; readonly ask_tokens: number; readonly ask_timeout_ms: number;
}
export const drawInAppPolicy = (pack as unknown as { draw_in_app: DrawInAppPolicy }).draw_in_app;

export interface Point { readonly x: number; readonly y: number }
export type DrawnThing =
  | { readonly kind: 'box' | 'round'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly label: string }
  | { readonly kind: 'arrow'; readonly from: Point; readonly to: Point }
  | { readonly kind: 'text'; readonly x: number; readonly y: number; readonly text: string };
/** A drawing in the points of one slide. The place of a text is its middle. */
export interface AppDrawing { readonly say: string; readonly width: number; readonly height: number; readonly things: readonly DrawnThing[] }

const RULES = (most: number) => `This drawing is made with the pointer in Keynote, on one empty slide that is wider than high. Use add-box (rectangle or ellipse), add-text and add-arrow only, at most ${most} things in all. `
  + 'Every arrow goes from one box to another. Colors and dashed lines cannot be made there: leave them out, and when the person asked for a color say in one short sentence of "say" that it stays without colors.';
const MARGIN = 60, LARGEST = 1.5, LABEL_ROOM = 20, LETTER = 18; // not-policy: paper left free round the drawing, how far a small one is made larger, and how far the words of an arrow stand from it, how wide one letter is
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const words = (value: unknown, most: number): string => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, most);

/** Where the words of a line stand: over it, or to the right of one that stands upright, as far away as they are wide in that direction. */
function besideLine(from: Point, to: Point, half: number): Point {
  const dx = to.x - from.x, dy = to.y - from.y, long = Math.hypot(dx, dy) || 1, turn = dx > 0 || (dx === 0 && dy > 0) ? 1 : -1, out = { x: (dy / long) * turn, y: (-dx / long) * turn };
  const away = LABEL_ROOM + half * Math.abs(out.x);
  return { x: Math.round((from.x + to.x) / 2 + out.x * away), y: Math.round((from.y + to.y) / 2 + out.y * away) };
}
/** The things of a drawing, moved and scaled into the slide. */
export function placeOnSlide(elements: readonly DrawingThing[], slide: { readonly width: number; readonly height: number }, most: number): readonly DrawnThing[] {
  const there = elements.filter((one) => one.isDeleted !== true), label = (id: string) => words(there.find((one) => one.type === 'text' && one.containerId === id)?.text, most);
  const isLine = (one: DrawingThing): boolean => one.type === 'arrow' || one.type === 'line';
  const ends = (one: DrawingThing): readonly [Point, Point] => {
    const points = (Array.isArray(one.points) ? one.points : []) as readonly (readonly [number, number])[], x = number(one.x), y = number(one.y), first = points[0] ?? [0, 0], last = points.at(-1) ?? [0, 0];
    return [{ x: x + first[0], y: y + first[1] }, { x: x + last[0], y: y + last[1] }];
  };
  const corners = there.flatMap((one): readonly Point[] => {
    const x = number(one.x), y = number(one.y);
    return isLine(one) ? ends(one) : one.type === 'text' && one.containerId ? [] : [{ x, y }, { x: x + number(one.width), y: y + number(one.height) }];
  });
  if (!corners.length) return [];
  const xs = corners.map((at) => at.x), ys = corners.map((at) => at.y), left = Math.min(...xs), top = Math.min(...ys), wide = Math.max(...xs) - left, high = Math.max(...ys) - top;
  const scale = Math.min(LARGEST, (slide.width - 2 * MARGIN) / Math.max(wide, 1), (slide.height - 2 * MARGIN) / Math.max(high, 1));
  const at = (x: number, y: number): Point => ({ x: Math.round((slide.width - wide * scale) / 2 + (x - left) * scale), y: Math.round((slide.height - high * scale) / 2 + (y - top) * scale) });
  const boxes: DrawnThing[] = [], arrows: DrawnThing[] = [], texts: DrawnThing[] = [];
  for (const one of there) {
    const x = number(one.x), y = number(one.y), width = number(one.width), height = number(one.height);
    if (isLine(one)) {
      const [a, b] = ends(one), from = at(a.x, a.y), to = at(b.x, b.y), said = label(one.id);
      arrows.push({ kind: 'arrow', from, to });
      if (said) texts.push({ kind: 'text', ...besideLine(from, to, said.length * LETTER / 2), text: said });
    } else if (one.type !== 'text') boxes.push({ kind: one.type === 'ellipse' ? 'round' : 'box', ...at(x, y), width: Math.round(width * scale), height: Math.round(height * scale), label: label(one.id) });
    else if (!one.containerId && words(one.text, most)) texts.push({ kind: 'text', ...at(x + width / 2, y + height / 2), text: words(one.text, most) });
  }
  return [...boxes, ...arrows, ...texts];
}

export type DrawingPlan = { readonly ok: true; readonly drawing: AppDrawing } | { readonly ok: false; readonly why: 'not-drawn' | 'too-large' };

export async function planAppDrawing(say: string, slide: { readonly width: number; readonly height: number }, ask: (system: string, user: string) => Promise<string>, policy: DrawInAppPolicy = drawInAppPolicy): Promise<DrawingPlan> {
  const answer = await askDrawing([], `${say}\n\n${RULES(policy.things_max)}`, ask);
  if (!answer.ok) return { ok: false, why: 'not-drawn' };
  const things = placeOnSlide(applyDrawingOps([], answer.ops).elements, slide, policy.label_max_chars);
  if (!things.length) return { ok: false, why: 'not-drawn' };
  // The words of an arrow are a thing of their own for the hand, so twice as many is still within what was asked.
  return things.length > policy.things_max * 2 ? { ok: false, why: 'too-large' } : { ok: true, drawing: { say: answer.say.trim(), ...slide, things } };
}
