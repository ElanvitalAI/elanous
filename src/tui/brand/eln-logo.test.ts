import { expect, test } from 'bun:test';
import { elnLogoLines, hexToRgb, isElnLogoRow, logoColorMode, rgbToAnsi256 } from './eln-logo.js';
import { nextFirstScreenLines } from '../branches/first-screen.js';
import { nextTuiActivityRows } from '../core/render.js';

const base = { version: '0.4.5 · official', model: 'gpt-6.1-terra', cwd: '~/work/app', theme: 'dark' as const };
const ESC = '\x1b';

test('colour level: NO_COLOR or no TTY is plain, COLORTERM truecolor/24bit is 24-bit, anything else is 256', () => {
  expect(logoColorMode({ NO_COLOR: '1', COLORTERM: 'truecolor' }, true)).toBe('plain');
  expect(logoColorMode({ COLORTERM: 'truecolor' }, false)).toBe('plain');
  expect(logoColorMode({ NO_COLOR: '', COLORTERM: 'truecolor' }, true)).toBe('truecolor');
  expect(logoColorMode({ COLORTERM: '24bit' }, true)).toBe('truecolor');
  expect(logoColorMode({ TERM: 'xterm-256color' }, true)).toBe('ansi256');
  expect(logoColorMode({}, true)).toBe('ansi256');
});

test('256-colour mapping picks the nearest cube or grey entry', () => {
  expect(rgbToAnsi256(hexToRgb('#E95047'))).toBe(167); // Icarus Red → cube (215,95,95)
  expect(rgbToAnsi256(hexToRgb('#F2F1EE'))).toBe(255); // warm white → grey #eeeeee
  expect(rgbToAnsi256(hexToRgb('#1D2751'))).toBe(236); // Deepsea → grey #303030
  expect(rgbToAnsi256([0, 0, 0])).toBe(16);
  expect(rgbToAnsi256([255, 0, 0])).toBe(196);
});

test('wide screen: mark and wordmark over version · model · cwd in seven rows', () => {
  const lines = elnLogoLines({ ...base, width: 100, availableRows: 12, mode: 'truecolor' });
  expect(lines).toHaveLength(7);
  expect(lines.every((line) => Bun.stringWidth(line) <= 100)).toBe(true);
  expect(lines.join('\n')).toContain(`${ESC}[0;38;2;233;80;71m`); // the red spark, truecolor
  expect(lines[4]).toContain('0.4.5 · official');
  expect(lines[5]).toContain('gpt-6.1-terra');
  expect(lines[6]).toContain('~/work/app');
  expect(lines.every(isElnLogoRow)).toBe(true);
});

test('256-colour terminals get 38;5 codes and never 24-bit ones', () => {
  const joined = elnLogoLines({ ...base, width: 100, availableRows: 12, mode: 'ansi256' }).join('\n');
  expect(joined).toContain(`${ESC}[0;38;5;167m`);
  expect(joined).not.toContain('38;2;');
  // Gradients snap to the declared stops (no per-channel hue shift such as cyan 152 between white and lavender).
  const used = [...new Set([...joined.matchAll(/[34]8;5;(\d+)/g)].map((match) => Number(match[1])))].sort((a, b) => a - b);
  expect(used).toEqual([61, 146, 167, 255]);
});

test('NO_COLOR: plain ASCII art, no escape bytes, the spark drawn as @', () => {
  const lines = elnLogoLines({ ...base, width: 100, availableRows: 12, mode: 'plain' });
  expect(lines).toHaveLength(7);
  expect(lines.every((line) => /^[\x20-\x7e…·]*$/.test(line))).toBe(true);
  expect(lines[0]!.trimEnd()).toBe('     """###.             "#');
  expect(lines.join('\n')).toContain('@');
});

test('narrower screen keeps the mark and drops the wordmark (name · version · model · cwd beside it)', () => {
  const lines = elnLogoLines({ ...base, width: 40, availableRows: 7, mode: 'plain' });
  expect(lines).toHaveLength(7);
  expect(lines[0]).toContain('Elanous');
  expect(lines[1]).toContain('0.4.5 · official');
  expect(lines.every((line) => Bun.stringWidth(line) <= 40)).toBe(true);
});

test('short or very narrow screen: one compact line, or nothing when even the name cannot fit', () => {
  expect(elnLogoLines({ ...base, width: 100, availableRows: 3, mode: 'plain' }))
    .toEqual(['@ Elanous 0.4.5 · official · gpt-6.1-terra · ~/work/app']);
  expect(elnLogoLines({ ...base, width: 20, availableRows: 7, mode: 'plain' })).toEqual(['@ Elanous 0.4.5 · o…']);
  expect(elnLogoLines({ ...base, width: 8, availableRows: 7, mode: 'plain' })).toEqual([]);
  expect(elnLogoLines({ ...base, width: 80, availableRows: 0, mode: 'plain' })).toEqual([]);
});

test('control bytes in the cwd never reach the screen', () => {
  const lines = elnLogoLines({ ...base, cwd: `~/a${ESC}]0;x\x07b`, width: 100, availableRows: 12, mode: 'plain' });
  expect(lines.join('\n')).not.toContain(ESC);
});

test('first screen: logo, a blank row, then the guidance; the log view keeps the logo colour', () => {
  const empty = { width: 80, availableRows: 14, hasMessages: false, hasActivity: false, hasNotices: false, hasDraft: false, busy: false };
  const lines = nextFirstScreenLines({ ...empty, logo: { ...base, mode: 'truecolor' } });
  expect(lines).toHaveLength(11);
  expect(lines[7]).toBe('');
  expect(lines[8]).toBe('· Chat — ask for anything in plain language');
  expect(nextTuiActivityRows(lines[0]!, 80)).toEqual([lines[0]!]);
  // Rows too few for the art: the guidance stays, the logo becomes one line.
  expect(nextFirstScreenLines({ ...empty, availableRows: 5, logo: { ...base, mode: 'plain' } })[0]).toStartWith('@ Elanous');
  // Work started: neither shows.
  expect(nextFirstScreenLines({ ...empty, hasMessages: true, logo: { ...base, mode: 'plain' } })).toEqual([]);
});
