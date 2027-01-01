// From the chat to the drawing board (CEO 12-28: «choose with a widget in the chat, and go over to Elanous Design when it should be in detail»):
// the choices of a chat card become drafts side by side, with real layers and the very colours that were chosen.
import type { CanvasOp, NewLayer } from './canvas-ops';
import { readColour } from './colour-kit';

export interface ChoiceLook { readonly name: string; readonly why?: string; readonly colors?: readonly string[];
  readonly page?: { readonly title: string; readonly text: string; readonly button: string; readonly bg: string; readonly fg: string; readonly muted: string; readonly accent: string; readonly accentOn: string; readonly surface: string } }

const WIDE = 960, HIGH = 640; // not-policy: a draft the size of a small laptop window
const light = (hex: string): number => [1, 3, 5].reduce((sum, at, i) => sum + parseInt(hex.slice(at, at + 2), 16) * [0.299, 0.587, 0.114][i]!, 0);
const text = (name: string, words: string, y: number, size: number, color: string, weight = 'Regular'): NewLayer => ({ name, text: words, at: { x: 64, y, w: WIDE - 128, h: Math.round(size * 1.5) }, style: { font: `Pretendard ${weight} ${size}`, color } });

function draft(look: ChoiceLook, id: string): CanvasOp | null {
  if (look.page) {
    const p = look.page;
    return { op: 'add-frame', id, title: look.name, note: look.why || undefined, width: WIDE, height: HIGH, fill: p.bg, layers: [
      text(look.name, p.title, 150, 48, p.fg, 'Bold'), text('Words', p.text || ' ', 250, 20, p.muted),
      ...(p.button ? [{ name: p.button, kind: 'button', text: p.button, at: { x: 64, y: 330, w: 200, h: 52 }, style: { fill: p.accent, color: p.accentOn, radius: 12, font: 'Pretendard SemiBold 17' } } as NewLayer] : []),
      { name: 'Picture', kind: 'container', at: { x: 64, y: 430, w: WIDE - 128, h: 150 }, style: { fill: p.surface, radius: 16 } } as NewLayer,
    ].filter((layer) => layer.text !== ' ') } as CanvasOp;
  }
  const colours = (look.colors ?? []).map(readColour).filter((one): one is string => one !== null).slice(0, 6);
  if (colours.length < 2) return null;
  // The lightest is the ground, the darkest the words, the first other one the button: how the set feels on a real screen.
  const sorted = [...colours].sort((a, b) => light(b) - light(a)), ground = light(sorted[0]!) > 150 ? sorted[0]! : '#ffffff', words = light(sorted.at(-1)!) < 120 ? sorted.at(-1)! : '#1d1d1f';
  const main = colours.find((one) => one !== ground && one !== words) ?? words, wide = (WIDE - 128 - (colours.length - 1) * 12) / colours.length;
  return { op: 'add-frame', id, title: look.name, note: look.why || undefined, width: WIDE, height: HIGH, fill: ground, layers: [
    text('Title', look.name, 90, 44, words, 'Bold'), ...(look.why ? [text('Words', look.why, 170, 20, words)] : []),
    { name: 'Button', kind: 'button', text: look.name.slice(0, 16), at: { x: 64, y: 240, w: 220, h: 52 }, style: { fill: main, color: light(main) > 160 ? '#111111' : '#ffffff', radius: 12, font: 'Pretendard SemiBold 17' } } as NewLayer,
    ...colours.map((fill, i) => ({ name: fill.toUpperCase(), kind: 'container', at: { x: Math.round(64 + i * (wide + 12)), y: 370, w: Math.round(wide), h: 200 }, style: { fill, radius: 14 } }) as NewLayer),
  ] } as CanvasOp;
}

/** Empty: none of the choices can be drawn as a draft. The picked ones stand first. */
export function choicesToDrafts(looks: readonly ChoiceLook[], picked: readonly number[] = []): readonly CanvasOp[] {
  const order = [...picked, ...looks.map((_, i) => i).filter((i) => !picked.includes(i))];
  const made = order.map((i) => (looks[i] ? draft(looks[i]!, `choice-${i + 1}`) : null)).filter((one): one is CanvasOp => one !== null);
  return picked.length === 1 && made.length ? [...made, { op: 'pick-frame', frame: `choice-${picked[0]! + 1}` }] : made;
}
