/**
 * DESIGN-START-IN-A-LOOK — a person picks a theme on the Design home and gets a document that already looks like it: one phone screen and one
 * wide screen made of the parts of the kit, in the three colours of the theme. The colours in between (cards, lines, quiet words) are mixed
 * from those three, and what could not be read afterwards is repaired by the same check the drawing page has.
 */
import { measureContrast, WCAG_NORMAL_TEXT_CONTRAST_RATIO } from '../theme/contrast.js';
import { checkDrawing, repairs } from './canvas-check.js';
import { applyCanvasOps } from './canvas-ops.js';
import { readColour } from './colour-kit.js';
import { createDesignBoard, type DesignBoard, type DesignFrame } from './design-model.js';
import type { FrameDress } from './wireframe-kit.js';

export interface ThemeSwatch { readonly bg: string; readonly fg: string; readonly accent: string }

const UNDER_THE_PARTS = 32; // not-policy: the air of the kit above a footer
const DARK = 0.18; // not-policy: the middle of light and dark as the eye sees it
const rgb = (hex: string): readonly number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (from: string, to: string, part: number): string => { const a = rgb(from), b = rgb(to); return `#${a.map((v, i) => Math.round(v + (b[i]! - v) * part).toString(16).padStart(2, '0')).join('')}`; };
const reads = (words: string, ground: string): boolean => (measureContrast(words, ground) ?? 0) >= WCAG_NORMAL_TEXT_CONTRAST_RATIO;
const better = (ground: string, ...inks: readonly string[]): string => inks.reduce((best, ink) => ((measureContrast(ink, ground) ?? 0) > (measureContrast(best, ground) ?? 0) ? ink : best));

/** Every grey of the kit in the colours of a theme. Null when a colour of the theme cannot be read. */
export function dressOf(swatch: ThemeSwatch): FrameDress | null {
  const [bg, fg, accent] = [swatch.bg, swatch.fg, swatch.accent].map((c) => readColour(c)?.slice(0, 7).toLowerCase());
  if (!bg || !fg || !accent) return null;
  const dark = (measureContrast(bg, '#000000') ?? 21) < (1 + DARK / 0.05), text = reads(fg, bg) ? fg : better(bg, '#ffffff', '#000000');
  return {
    ground: bg, text, accent, onAccent: better(accent, '#ffffff', bg, text),
    card: dark ? mix(bg, text, 0.06) : mix(bg, '#ffffff', 0.7), soft: mix(bg, text, dark ? 0.1 : 0.05), line: mix(bg, text, dark ? 0.18 : 0.12), quiet: mix(bg, text, 0.24), subtle: mix(bg, text, 0.68),
  };
}

const PHONE = ['top-bar', 'big-heading', 'search', 'card', 'list', 'bottom-tabs'], WIDE = ['top-bar', 'big-heading', 'card-grid', 'table', 'footer'];

/** The footer comes right under the last part, and the screen ends with it: no empty half under a short page. */
function endsWithItsParts(frame: DesignFrame): DesignFrame {
  const foot = frame.layers.at(-1), above = frame.layers.slice(0, -1);
  if (!foot?.at || above.some((layer) => !layer.at)) return frame;
  const y = Math.max(...above.map((layer) => layer.at!.y + layer.at!.h)) + UNDER_THE_PARTS;
  return { ...frame, height: Math.round(y + foot.at.h), layers: [...above, { ...foot, at: { ...foot.at, y: Math.round(y) } }] };
}

/** The first two screens of a document in the look of a theme. Null when the theme has no colours to draw with. */
export function startInTheme(title: string, swatch: ThemeSwatch, lang: 'ko' | 'en', now: string): Pick<DesignBoard, 'title' | 'frames'> | null {
  const colours = dressOf(swatch);
  if (!colours) return null;
  const phone = lang === 'ko' ? '휴대폰 화면' : 'Phone screen', wide = lang === 'ko' ? '넓은 화면' : 'Wide screen';
  const bare = createDesignBoard({ id: 'start', projectId: 'start', title, updatedAt: now });
  const started = applyCanvasOps(bare, [
    { op: 'add-frame', id: 'phone', title: phone, device: 'mobile', width: 390, height: 844 },
    ...PHONE.map((part) => ({ op: 'add-part' as const, frame: 'phone', part, lang })),
    { op: 'add-frame', id: 'wide', title: wide, device: 'web', width: 1280, height: 800 },
    ...WIDE.map((part) => ({ op: 'add-part' as const, frame: 'wide', part, lang })),
    { op: 'dress-frame', frame: 'phone', colours }, { op: 'dress-frame', frame: 'wide', colours },
  ], now).board;
  const drawn = { ...started, frames: started.frames.map((frame) => frame.id === 'wide' ? endsWithItsParts(frame) : frame) };
  const faults = drawn.frames.flatMap((f) => checkDrawing(drawn, f.id).faults).filter((f) => f.kind === 'contrast');
  const mend = repairs(drawn, faults);
  return { title, frames: (mend.length ? applyCanvasOps(drawn, mend, now).board : drawn).frames };
}
