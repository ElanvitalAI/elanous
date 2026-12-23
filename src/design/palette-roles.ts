import { contrastRatio } from './web-contrast.js';

/** The existing CSS token names used by Design boards. */
export type PaletteRoles = Readonly<Record<'--bg' | '--surface' | '--fg' | '--border' | '--accent', string>>;

/** Input order: background, surface, foreground, border, accent. */
export function paletteToRoles(hex: readonly string[]): PaletteRoles {
  if (hex.length !== 5) throw new Error('Enter exactly five HEX colors.');
  const colors = hex.map(value => {
    const match = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim());
    if (!match) throw new Error(`Invalid HEX color: ${value}`);
    const digits = match[1].toUpperCase();
    return `#${digits.length === 3 ? [...digits].map(c => c + c).join('') : digits}`;
  });
  return { '--bg': colors[0], '--surface': colors[1], '--fg': colors[2], '--border': colors[3], '--accent': colors[4] };
}

export function paletteContrastWarnings(roles: PaletteRoles): readonly string[] {
  const rgb = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
  return (['--bg', '--surface'] as const).flatMap(background => {
    const ratio = contrastRatio(rgb(roles['--fg']), rgb(roles[background]));
    return ratio < 4.5 ? [`Text on ${background === '--bg' ? 'background' : 'surface'} has ${ratio.toFixed(2)}:1 contrast (minimum 4.5:1).`] : [];
  });
}
