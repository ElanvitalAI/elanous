// The colours a Ghostty config may name (Ghostty src/terminal/color.zig RGB.parse): #RGB, #RRGGBB, #RRRGGGBBB, #RRRRGGGGBBBB, the same
// without # for 3 and 6 digits, rgb:h/h/h, rgbi:f/f/f and the X11 names.
import type { Hex } from './look.js';
import { X11_COLOURS } from './x11-colours.js';

let names: Map<string, Hex> | undefined;
const byName = (name: string): Hex | undefined => {
  names ??= new Map(X11_COLOURS.replace(/\n/g, '').split(',').map((row) => row.split(' ')).map(([key, hex]) => [key!, `#${hex}` as Hex]));
  return names.get(name.toLowerCase().replace(/ /g, ''));
};
/** One channel of 1 to 4 hex digits, scaled to a byte. */
const channel = (digits: string): number => Math.floor((parseInt(digits, 16) * 255) / (16 ** digits.length - 1));
const hexOf = (parts: readonly number[]): Hex => `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;

export function parseColour(text: string): Hex | null {
  const input = text.replace(/^[ \t]+|[ \t]+$/g, '');
  const digits = /^#?([0-9a-f]+)$/i.exec(input)?.[1];
  const step = digits && digits.length % 3 === 0 ? digits.length / 3 : 0;
  if (input.startsWith('#')) return digits && step >= 1 && step <= 4 ? hexOf([0, 1, 2].map((n) => channel(digits.slice(n * step, (n + 1) * step)))) : null;
  const named = byName(input);
  if (named) return named;
  if (digits && (step === 1 || step === 2)) return hexOf([0, 1, 2].map((n) => channel(digits.slice(n * step, (n + 1) * step))));
  const hex = /^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/i.exec(input);
  if (hex) return hexOf(hex.slice(1).map(channel));
  const share = /^rgbi:([\d.]+)\/([\d.]+)\/([\d.]+)$/.exec(input)?.slice(1).map(Number);
  return share?.every((n) => n >= 0 && n <= 1) ? hexOf(share.map((n) => Math.floor(n * 255))) : null;
}

/** «N=COLOUR», N as 12, 0xC, 0o14 or 0b1100. */
export function parsePaletteEntry(text: string): readonly [number, Hex] | null {
  const at = text.indexOf('=');
  const index = text.slice(0, Math.max(0, at)).trim(), colour = at < 0 ? null : parseColour(text.slice(at + 1));
  if (!colour || !/^(\d+|0x[0-9a-f]+|0o[0-7]+|0b[01]+)$/i.test(index)) return null;
  const n = Number(index);
  return n <= 255 ? [n, colour] : null;
}
