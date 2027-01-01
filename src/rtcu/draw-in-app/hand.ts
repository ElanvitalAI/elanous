// SKYDIVE-DRAWS-IN-AN-APP — the pointer steps of one drawing. Buttons are found by the names and the shape the program itself gives them, never by a fixed place;
// a part that is not there ends the drawing and nothing is guessed.
import { drawInAppPolicy, type AppDrawing, type DrawInAppPolicy, type Point } from './plan.js';

export interface Part { readonly role: string; readonly title?: string; readonly active?: boolean; readonly node?: number; readonly parent?: number; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
/** What the supervised hand offers; every step throws when it was refused or the run was stopped. */
export interface DrawHand {
  /** The parts of the window now; null while the list is not whole. */
  look(): Promise<readonly Part[] | null>;
  click(at: Point): Promise<void>;
  drag(from: Point, to: Point): Promise<void>;
  type(text: string): Promise<void>;
  key(keys: string): Promise<void>;
  rest(): Promise<void>;
}
export interface SlideOnScreen { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const middle = (part: Part): Point => ({ x: part.x + part.w / 2, y: part.y + part.h / 2 });
const COLUMNS = 3, SHOWN = 15, ARROW = 1, ROUNDED = 4, CIRCLE = 5; // not-policy: Keynote's own sheet of shapes, rows of three in every language
const NEW_SHAPE = 100; // not-policy: a new shape is this wide and high, in points of the slide, and stands in the middle
const FREE = 24; // not-policy: a place at the edge of the paper where nothing is drawn (plan.ts keeps 60 free)
const NEAR = 3; // not-policy: a shape that stands this close is not moved again

export function toolsOf(all: readonly Part[], policy: DrawInAppPolicy = drawInAppPolicy): { readonly shape: Part; readonly text: Part; readonly paper: Part } | null {
  const front = all.filter((one) => one.active !== false);
  const named = (role: string, names: readonly string[]) => front.filter((one) => one.role === role && names.includes(one.title ?? ''));
  const shape = named('AXCheckBox', policy.shape_buttons), text = named('AXButton', policy.text_buttons);
  const paper = front.filter((one) => one.role === 'AXScrollArea').sort((a, b) => b.w * b.h - a.w * a.h)[0];
  return shape.length === 1 && text.length === 1 && paper ? { shape: shape[0]!, text: text[0]!, paper } : null;
}
/** The slide is as large as it fits into the paper, in its middle. */
export function slideIn(paper: Part, drawing: { readonly width: number; readonly height: number }): SlideOnScreen {
  const scale = Math.min(paper.w / drawing.width, paper.h / drawing.height), width = drawing.width * scale, height = drawing.height * scale;
  return { x: paper.x + (paper.w - width) / 2, y: paper.y + (paper.h - height) / 2, width, height };
}
/** The buttons of the open sheet of shapes in reading order, or null while it is not wholly there. */
export function shapeSheet(all: readonly Part[]): readonly Part[] | null {
  const sheets = all.filter((one) => one.role === 'AXPopover' && one.active !== false), byNode = new Map(all.map((one) => [one.node, one]));
  if (sheets.length !== 1) return null;
  const inside = (one: Part): boolean => {
    let at: Part | undefined = one;
    for (let n = 0; at && n < all.length; n += 1) {
      if (at === sheets[0]) return true;
      at = byNode.get(at.parent);
    }
    return false;
  };
  const buttons = all.filter((one) => one.role === 'AXButton' && !one.title && inside(one)), size = buttons.map((one) => one.w).sort((a, b) => a - b)[Math.floor(buttons.length / 2)];
  const sheet = buttons.filter((one) => one.w === size && one.h === size).sort((a, b) => a.y - b.y || a.x - b.x);
  return sheet.length === SHOWN && new Set(sheet.map((one) => one.x)).size === COLUMNS && new Set(sheet.map((one) => one.y)).size === SHOWN / COLUMNS ? sheet : null;
}

/** Draws every thing one after another and says where the slide stands. */
export async function drawWithHand(hand: DrawHand, drawing: AppDrawing, policy: DrawInAppPolicy = drawInAppPolicy): Promise<SlideOnScreen> {
  const seen = async <T>(read: (all: readonly Part[]) => T | null): Promise<T | null> => {
    for (let go = 0; go < policy.tries; go += 1) {
      const all = await hand.look(), found = all && read(all);
      if (found) return found;
      await hand.rest();
    }
    return null;
  };
  const tools = await seen((all) => toolsOf(all, policy));
  if (!tools) throw new Error('tools_not_found');
  const slide = slideIn(tools.paper, drawing), scale = slide.width / drawing.width;
  const on = (at: Point): Point => ({ x: slide.x + at.x * scale, y: slide.y + at.y * scale }), half = NEW_SHAPE / 2, centre: Point = { x: drawing.width / 2, y: drawing.height / 2 };
  const pull = async (from: Point, to: Point): Promise<void> => { if (Math.hypot(to.x - from.x, to.y - from.y) >= NEAR) await hand.drag(on(from), on(to)); };
  const letGo = async (): Promise<void> => { await hand.click(on({ x: FREE, y: drawing.height - FREE })); await hand.rest(); };
  const insert = async (which: number): Promise<void> => {
    await hand.click(middle(tools.shape));
    let sheet = await seen(shapeSheet);
    // A window that has only just come up can swallow the first press.
    if (!sheet) { await letGo(); await hand.click(middle(tools.shape)); sheet = await seen(shapeSheet); }
    if (!sheet) throw new Error('shapes_not_found');
    await hand.click(middle(sheet[which]!));
    await hand.rest();
  };
  const write = async (text: string): Promise<void> => { await hand.type(text); await hand.key(policy.keys[0]!); };
  for (const thing of drawing.things) {
    if (thing.kind === 'arrow') {
      await insert(ARROW);
      await pull({ x: centre.x - half, y: centre.y + half }, thing.from);
      await pull({ x: centre.x + half, y: centre.y - half }, thing.to);
    } else if (thing.kind === 'text') {
      await hand.click(middle(tools.text));
      await hand.rest();
      await write(thing.text);
      await pull(centre, thing);
    } else {
      await insert(thing.kind === 'round' ? CIRCLE : ROUNDED);
      // The size first, while its corner is where it was put; then the place. The program pulls a moved shape into line with the others.
      await pull({ x: centre.x + half, y: centre.y + half }, { x: centre.x - half + thing.width, y: centre.y - half + thing.height });
      await pull({ x: centre.x - half + thing.width / 2, y: centre.y - half + thing.height / 2 }, { x: thing.x + thing.width / 2, y: thing.y + thing.height / 2 });
      if (thing.label) await write(thing.label);
    }
  }
  // Nothing stays chosen, so the picture has no handles on it.
  await letGo();
  return slide;
}
