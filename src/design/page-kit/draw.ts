// PAGE-KIT — the pen the page pictures are drawn with (art.ts · scenes.ts): one canvas, the theme's own colors, seeded numbers.
export const W = 1200;
export const H = 900; // not-policy: height of the drawing canvas, in SVG units
export const A = 'var(--accent)', B = 'var(--accent-2)', F = 'var(--fg)', G = 'var(--bg)', S = 'var(--surface)';
export const CREAM = '#fffaf2';
export const mix = (one: string, share: number, two: string): string => `color-mix(in oklab, ${one} ${Math.round(share)}%, ${two})`;

/** Small seeded random numbers (mulberry32). */
export function dice(seed: number): (from: number, to: number) => number {
  let a = (seed * 2654435761) >>> 0;
  return (from, to) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return from + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (to - from);
  };
}
export type Dice = ReturnType<typeof dice>;
export const n = (value: number): string => String(Math.round(value * 10) / 10);
export const rect = (x: number, y: number, w: number, h: number, fill: string, more = ''): string => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${more}/>`;
export const circle = (x: number, y: number, r: number, fill: string, more = ''): string => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}"${more}/>`;
export const path = (d: string, fill: string, more = ''): string => `<path d="${d}" fill="${fill}"${more}/>`;

export const oval = (x: number, y: number, rx: number, ry: number, fill: string, more = ''): string => `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="${fill}"${more}/>`;
export const line = (d: string, color: string, width: number, more = ''): string => path(d, 'none', ` stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"${more}`);
/** One of these. */
export const one = <T>(d: Dice, of: readonly T[]): T => of[Math.min(of.length - 1, Math.floor(d(0, of.length)))]!;
