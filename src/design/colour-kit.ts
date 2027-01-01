// Choosing a colour in Elanous Design (CEO 12-28: «picking colours and picking elements matter more»): read any way a person writes a
// colour, show it as another way, its lighter and darker steps, colours that go with it, ready palettes, and the colours a board uses.
// The palettes are computed here (OKLCH: even steps for the eye), so nothing is copied from anybody's set.
import type { DesignBoard, DesignLayer } from './design-model';
import type { DesignGradient } from './free-canvas';
import type { CanvasOp } from './canvas-ops';

export type ColourForm = 'HEX' | 'RGB' | 'HSL';
export interface ColourPalette { readonly name: string; readonly rows: readonly (readonly string[])[] }

const two = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
const hexOf = (r: number, g: number, b: number, a = 1): string => `#${two(r)}${two(g)}${two(b)}${a < 1 ? two(a * 255) : ''}`;
const rgbOf = (hex: string): readonly [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as readonly [number, number, number];

function hslToHex(h: number, s: number, l: number, a: number): string {
  const f = (n: number): number => { const k = (n + h / 30) % 12; return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
  return hexOf(f(0), f(8), f(4), a);
}

/** `#abc`, `abc`, `#aabbcc`, `#aabbccdd`, `rgb(1, 2, 3)`, `rgb(1 2 3 / 50%)`, `hsl(210 40% 50%)` → lower-case HEX with six or eight digits; anything else → null. */
export function readColour(text: string): string | null {
  const t = text.trim().toLowerCase();
  const plain = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/u.exec(t)?.[1];
  if (plain) { const full = plain.length === 3 ? [...plain].map((c) => c + c).join('') : plain; return `#${full.endsWith('ff') && full.length === 8 ? full.slice(0, 6) : full}`; }
  const call = /^(rgb|hsl)a?\(([^()]+)\)$/u.exec(t);
  if (!call) return null;
  const parts = call[2]!.split(/[\s,/]+/u).filter(Boolean);
  if (parts.length < 3 || parts.length > 4 || !parts.every((p, i) => (i === 0 && call[1] === 'hsl' ? /^-?\d+(?:\.\d+)?(?:deg)?$/u : /^\d+(?:\.\d+)?%?$/u).test(p))) return null;
  const part = (i: number, whole: number): number => { const p = parts[i]!, n = parseFloat(p); return p.endsWith('%') ? (n / 100) * whole : n; };
  const a = parts[3] === undefined ? 1 : Math.min(1, part(3, 1));
  if (call[1] === 'rgb') return [0, 1, 2].every((i) => part(i, 255) <= 255) ? hexOf(part(0, 255), part(1, 255), part(2, 255), a) : null;
  if (!parts[1]!.endsWith('%') || !parts[2]!.endsWith('%') || part(1, 1) > 1 || part(2, 1) > 1) return null;
  return hslToHex(((parseFloat(parts[0]!) % 360) + 360) % 360, part(1, 1), part(2, 1), a);
}

export function writeColour(hex: string, form: ColourForm): string {
  const six = readColour(hex);
  if (!six || form === 'HEX') return (six ?? hex).toUpperCase();
  const [r, g, b] = rgbOf(six), a = six.length === 9 ? Math.round((parseInt(six.slice(7), 16) / 255) * 100) / 100 : 1, end = a < 1 ? ` / ${a}` : '';
  if (form === 'RGB') return `rgb(${r} ${g} ${b}${end})`;
  const [x, y, z] = [r / 255, g / 255, b / 255], max = Math.max(x, y, z), min = Math.min(x, y, z), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1)), h = d === 0 ? 0 : max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return `hsl(${Math.round(h * 60)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%${end})`;
}

// OKLab, Björn Ottosson's published matrices. 출처: https://bottosson.github.io/posts/oklab/ (public domain)
function toLch(hex: string): { l: number; c: number; h: number } {
  const [r, g, b] = rgbOf(hex).map((n) => { const v = n / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180) / Math.PI };
}
function linear(l: number, c: number, h: number): readonly number[] {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z];
}
/** The nearest colour a screen can show: the strength gives way, never the lightness or the hue. */
export function lch(l: number, c: number, h: number): string {
  const fits = (k: number): boolean => linear(l, k, h).every((v) => v >= -0.0005 && v <= 1.0005);
  let low = 0, high = c;
  if (!fits(c)) for (let i = 0; i < 18; i += 1) { const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid; } else low = c;
  const [r, g, b] = linear(l, low, h).map((v) => { const u = Math.max(0, Math.min(1, v)); return 255 * (u <= 0.0031308 ? u * 12.92 : 1.055 * u ** (1 / 2.4) - 0.055); });
  return hexOf(r!, g!, b!);
}

/** The nearest lightness of the same colour that `good` accepts: a little darker or lighter, never another hue. Null when none does. */
export function asRead(hex: string, good: (hex: string) => boolean, way?: 'darker' | 'lighter'): string | null {
  const six = readColour(hex)?.slice(0, 7);
  if (!six) return null;
  const { l, c, h } = toLch(six);
  for (let n = 1; n <= 100; n += 1) for (const to of [...(way === 'lighter' ? [] : [l - n / 100]), ...(way === 'darker' ? [] : [l + n / 100])]) { // not-policy: steps too small for the eye
    if (to < 0 || to > 1) continue;
    const next = lch(to, c, h);
    if (good(next)) return next;
  }
  return null;
}

const LIGHTS = [0.97, 0.93, 0.87, 0.79, 0.7, 0.61, 0.52, 0.43, 0.34, 0.25]; // not-policy: even steps for the eye, light to dark
const strength = (l: number, most: number): number => most * Math.min(1, (1 - l) * 3.4, l * 2.4); // very light and very dark steps carry less colour

/** Ten steps of the same colour, light to dark. */
export function shades(hex: string): readonly string[] {
  const six = readColour(hex);
  if (!six) return [];
  const { c, h } = toLch(six);
  return LIGHTS.map((l) => lch(l, strength(l, c), h));
}
/** Neighbours, thirds and the opposite of a colour, as light and as strong as it is. */
export function goTogether(hex: string): readonly string[] {
  const six = readColour(hex);
  if (!six) return [];
  const { l, c, h } = toLch(six);
  return [-60, -30, 30, 60, 120, 180, 240].map((turn) => lch(l, Math.max(c, 0.05), h + turn));
}

const HUES = [20, 45, 70, 95, 140, 170, 210, 245, 270, 300, 340]; // not-policy: red, orange, amber, yellow, green, teal, cyan, blue, indigo, violet, pink
const ring = (lights: readonly number[], most: number): readonly (readonly string[])[] => lights.map((l) => HUES.map((h) => lch(l, strength(l, most), h)));
export const COLOUR_PALETTES: readonly ColourPalette[] = [
  { name: 'Everyday', rows: [LIGHTS.concat(0.15).map((l) => lch(l, 0.006, 260)), ...ring([0.93, 0.79, 0.64, 0.52, 0.38], 0.19)] },
  { name: 'Pastel', rows: ring([0.95, 0.9, 0.84], 0.09) },
  { name: 'Vivid', rows: ring([0.74, 0.64, 0.54], 0.3) },
  { name: 'Calm', rows: ring([0.86, 0.7, 0.54, 0.38], 0.055) },
  { name: 'Deep', rows: ring([0.42, 0.33, 0.24], 0.13) },
];

type Spot = { readonly hex: string; readonly times: number };
const six = (hex: string | undefined): string | null => (hex ? readColour(hex) : null);
function each(layers: readonly DesignLayer[], see: (layer: DesignLayer) => void): void { for (const layer of layers) { see(layer); each(layer.children ?? [], see); } }

/** The colours really on the board, most used first. */
export const boardColours = (board: DesignBoard, most = 24): readonly Spot[] => tally(board.frames, most);
/** The colours of some layers and of what lies in them, most used first. */
export const coloursOf = (layers: readonly DesignLayer[], most = 12): readonly Spot[] => tally([{ layers }], most);

function tally(frames: readonly { readonly fill?: string; readonly gradient?: DesignGradient; readonly layers: readonly DesignLayer[] }[], most: number): readonly Spot[] {
  const times = new Map<string, number>();
  const add = (hex: string | undefined): void => { const one = six(hex); if (one) times.set(one, (times.get(one) ?? 0) + 1); };
  const grade = (g: DesignGradient | undefined): void => { add(g?.from); add(g?.to); };
  for (const frame of frames) {
    if (frame.gradient) grade(frame.gradient); else add(frame.fill);
    each(frame.layers, (layer) => {
      const s = layer.style ?? {};
      if (s.gradient) grade(s.gradient); else { add(s.fill); if (!s.fill) for (const path of layer.shape?.paths ?? []) { add(path.fill); add(path.stroke); } }
      add(s.color); add(s.stroke);
    });
  }
  return [...times].map(([hex, n]) => ({ hex, times: n })).sort((a, b) => b.times - a.times || a.hex.localeCompare(b.hex)).slice(0, most);
}

/** One colour becomes another wherever it is a value of a layer or a frame, or only in the layers `within`; locked layers stay. */
export function recolour(board: DesignBoard, from: string, to: string, within?: readonly string[]): readonly CanvasOp[] {
  const old = readColour(from), next = readColour(to), ops: CanvasOp[] = [];
  if (!old || !next || old === next) return ops;
  const same = (hex: string | undefined): boolean => six(hex) === old;
  const grade = (g: DesignGradient | undefined): DesignGradient | null => (g && (same(g.from) || same(g.to)) ? { ...g, from: same(g.from) ? next : g.from, to: same(g.to) ? next : g.to } : null);
  for (const frame of board.frames) {
    const ground = grade(frame.gradient), meant = new Set<string>();
    if (within) each(frame.layers, (layer) => { if (within.includes(layer.id)) each([layer], (l) => meant.add(l.id)); });
    if (within) { /* the ground is not chosen */ } else if (ground) ops.push({ op: 'set-frame', frame: frame.id, gradient: ground });
    else if (same(frame.fill)) ops.push({ op: 'set-frame', frame: frame.id, fill: next });
    each(frame.layers, (layer) => {
      if (layer.locked || (within && !meant.has(layer.id))) return;
      const s = layer.style ?? {}, g = grade(s.gradient);
      const style = { ...(same(s.fill) ? { fill: next } : {}), ...(same(s.color) ? { color: next } : {}), ...(same(s.stroke) ? { stroke: next } : {}), ...(g ? { gradient: g } : {}) };
      const drawn = !s.fill && !s.gradient && layer.shape?.paths.some((p) => same(p.fill) || same(p.stroke)); // a fill of the layer lies over its paths
      if (drawn || Object.keys(style).length) ops.push({ op: 'set-layer', frame: frame.id, layer: layer.id, ...(Object.keys(style).length ? { style } : {}), ...(drawn ? { paint: { from: old, to: next } } : {}) });
    });
  }
  return ops;
}
