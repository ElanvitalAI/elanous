import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { GHOSTTY_DEFAULT_LOOK, type TerminalLook } from '../../../../../../src/ghostty-look/look';
import { withTheme } from '../../../../../../src/ghostty-look/themes';
import { GhosttyRuntime, GhosttyTerminalCore, type GhosttySnapshot } from './core';
import { adjusted, colourOf, contrast, readable, type FramePaint } from './look-paint';
import { renderGhosttyFrame, type GhosttyCanvas } from './renderer';
import { GhosttyTerminal } from './terminal';

const runtime = GhosttyRuntime.fromBytes(readFileSync(new URL('../../../../public/libghostty/ghostty-vt.wasm', import.meta.url)));
const mocha: TerminalLook = withTheme(GHOSTTY_DEFAULT_LOOK, 'Catppuccin Mocha');
const hex = (c: { r: number; g: number; b: number } | null | undefined): string => (c ? `#${[c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, '0')).join('')}` : 'none');

async function screen(look: TerminalLook | null, text: string, cols = 20): Promise<GhosttySnapshot> {
  const terminal = new GhosttyTerminal({ runtime: Promise.resolve(runtime), cols, rows: 3, look });
  terminal.write(text); await terminal.whenReady();
  const seen = terminal.snapshot()!; terminal.dispose(); return seen;
}
interface Drawn { readonly what: 'rect' | 'text' | 'clear'; readonly text: string; readonly x: number; readonly y: number; readonly w: number; readonly colour: string; readonly alpha: number }
function draw(snapshot: GhosttySnapshot, paint?: Partial<FramePaint> & { look: TerminalLook }): Drawn[] {
  const out: Drawn[] = [];
  const add = (what: Drawn['what'], text: string, x: number, y: number, w: number) => out.push({ what, text, x, y, w, colour: String(ctx.fillStyle), alpha: ctx.globalAlpha ?? 1 });
  const ctx: GhosttyCanvas = { fillStyle: '', font: '', textBaseline: 'top', globalAlpha: 1, fillRect: (x, y, w) => add('rect', '', x, y, w), clearRect: (x, y, w) => add('clear', '', x, y, w),
    fillText: (text, x, y) => add('text', text, x, y, 0), measureText: (text) => ({ width: [...text].length * 10 }) };
  renderGhosttyFrame(ctx, snapshot, { cellWidth: 10, cellHeight: 20, fontFamily: 'f', fontSize: 10, baseline: 15 }, paint && { selection: null, focused: true, opacity: 1, ...paint });
  return out;
}
const texts = (drawn: readonly Drawn[]): string[] => drawn.filter((one) => one.what === 'text').map((one) => one.text);

test('the core shows the sixteen colours, the 256 table and the cursor of the look', async () => {
  const look = { ...mocha, palette: { ...mocha.palette, 200: '#010203' as const }, cursorShape: 'bar' as const };
  const seen = await screen(look, '\x1b[31mr\x1b[92mg\x1b[38;5;200mx\x1b[38;5;201my\x1b[0mp\x1b[44mb');
  expect(seen.rowData[0]!.cells.slice(0, 5).map((cell) => hex(cell.foreground))).toEqual(['#f38ba8', '#c2ecbf', '#010203', '#ff00ff', '#cdd6f4']);
  expect(hex(seen.rowData[0]!.cells[5]!.background)).toBe('#89b4fa');
  expect([hex(seen.background), hex(seen.cursorColor), seen.cursorShape]).toEqual(['#1e1e2e', '#f5e0dc', 'bar']);
});

test('what a program sets by itself stands above the look; when it gives that back, the look is there again', async () => {
  const terminal = new GhosttyTerminal({ runtime: Promise.resolve(runtime), cols: 10, rows: 2, look: mocha }); await terminal.whenReady();
  terminal.write('\x1b]4;1;#112233\x07\x1b]12;#445566\x07\x1b[4 q\x1b[31mr');
  const seen = terminal.snapshot()!;
  expect([hex(seen.rowData[0]!.cells[0]!.foreground), hex(seen.cursorColor), seen.cursorShape]).toEqual(['#112233', '#445566', 'underline']);
  terminal.reset('\x1b]104\x07\x1b]112\x07\x1b[31mr');
  const again = terminal.snapshot()!;
  expect([hex(again.background), hex(again.cursorColor), again.cursorShape]).toEqual(['#1e1e2e', '#f5e0dc', 'block']);
  expect(hex(again.rowData[0]!.cells[0]!.foreground)).toBe('#f38ba8');
  terminal.dispose();
});

test('bold-color: bright takes the brighter eight, a colour goes to plain bold text', async () => {
  const text = '\x1b[1mp\x1b[31mr\x1b[91mR\x1b[38;2;1;2;3mt\x1b[0;31mr';
  const colours = async (boldColor: TerminalLook['boldColor']) => (await screen({ ...mocha, boldColor }, text)).rowData[0]!.cells.slice(0, 5).map((cell) => hex(cell.foreground));
  expect(await colours(null)).toEqual(['#cdd6f4', '#f38ba8', '#f7aec2', '#010203', '#f38ba8']);
  expect(await colours('bright')).toEqual(['#cdd6f4', '#f7aec2', '#f7aec2', '#010203', '#f38ba8']);
  expect(await colours('#abcdef')).toEqual(['#abcdef', '#f7aec2', '#f7aec2', '#010203', '#f38ba8']);
});

test('a look put on and taken off: the core is as before', () => {
  const core = new GhosttyTerminalCore(runtime, 8, 1); core.write('\x1b[31mr\x1b[38;5;200mx');
  const before = JSON.stringify(core.snapshot());
  core.setLook({ palette: { 1: { r: 1, g: 2, b: 3 }, 200: { r: 4, g: 5, b: 6 } }, cursor: { r: 7, g: 8, b: 9 }, cursorShape: 'bar', bold: 'bright' });
  expect(hex(core.snapshot().rowData[0]!.cells[1]!.foreground)).toBe('#040506');
  core.setLook(null);
  expect(JSON.stringify(core.snapshot())).toBe(before);
  core.dispose();
});

test('without a look every call to the canvas is the one it was: no transparency, no other colours', async () => {
  const drawn = draw(await screen(null, '\x1b[2mfaint\x1b[0m =>'));
  expect(drawn.every((one) => one.alpha === 1 && one.what !== 'clear')).toBe(true);
  expect(texts(drawn)).toEqual(['f', 'a', 'i', 'n', 't', ' ', '=', '>']);
});

test('minimum-contrast: text too close to its background becomes black or white; lines keep their colour', async () => {
  const look = { ...mocha, minimumContrast: 3 };
  const drawn = draw(await screen(look, '\x1b[38;2;40;40;60mA─\x1b[48;2;250;250;250;38;2;255;255;200mB\x1b[0mC'), { look });
  expect(drawn.filter((one) => one.what === 'text').map((one) => one.colour)).toEqual(['rgb(255,255,255)', 'rgb(40,40,60)', 'rgb(0,0,0)', 'rgb(205,214,244)']);
  expect(contrast(colourOf('#ffffff'), colourOf('#000000'))).toBeCloseTo(21, 5);
  expect(readable(colourOf('#777777'), colourOf('#777777'), 1)).toEqual(colourOf('#777777'));
});

test('faint text is mixed by faint-opacity', async () => {
  const look = { ...mocha, faintOpacity: 0.7 };
  expect(draw(await screen(look, '\x1b[2mf\x1b[0mn'), { look }).filter((one) => one.what === 'text').map((one) => one.alpha)).toEqual([0.7, 1]);
});

test('transparency: the canvas is cleared, a background of a program and a swapped cell stay solid unless asked', async () => {
  const seen = await screen(mocha, 'a\x1b[41mb\x1b[0;7mc');
  const backs = (look: TerminalLook) => draw(seen, { look, opacity: 0.8 }).filter((one) => one.what === 'rect' && one.y === 0 && one.x < 30).map((one) => [one.x, one.alpha]);
  expect(draw(seen, { look: mocha, opacity: 0.8 })[0]).toMatchObject({ what: 'clear', w: 200 });
  expect(backs(mocha)).toEqual([[10, 1], [20, 1]]);
  expect(backs({ ...mocha, backgroundOpacityCells: true })).toEqual([[10, 0.8], [20, 1]]);
});

test('selected text has the two colours of the look, or the terminal\'s own two swapped', async () => {
  const seen = await screen(mocha, 'abc'), selection = { start: { col: 1, row: 0 }, end: { col: 1, row: 0 } };
  const pair = (look: TerminalLook) => { const drawn = draw(seen, { look, selection }); return [drawn.find((one) => one.what === 'rect' && one.x === 10)!.colour, drawn.find((one) => one.text === 'b')!.colour]; };
  expect(pair(mocha)).toEqual(['rgb(245,224,220)', 'rgb(30,30,46)']);
  expect(pair({ ...mocha, selectionBackground: null, selectionForeground: null })).toEqual(['rgb(205,214,244)', 'rgb(30,30,46)']);
  expect(pair({ ...mocha, selectionBackground: 'cell-foreground', selectionForeground: 'cell-background' })).toEqual(['rgb(205,214,244)', 'rgb(30,30,46)']);
});

test('the cursor: a block with the letter in it, a frame when the terminal is not in front, two columns on Hangul', async () => {
  const seen = await screen(mocha, '가\x1b[1G'), cursor = 'rgb(245,224,220)';
  const block = draw(seen, { look: mocha });
  expect(block.find((one) => one.what === 'rect' && one.colour === cursor)).toMatchObject({ x: 0, w: 20 });
  expect(block.find((one) => one.text === '가')!.colour).toBe('rgb(30,30,46)');
  const away = draw(seen, { look: mocha, focused: false });
  expect(away.filter((one) => one.what === 'rect' && one.colour === cursor).length).toBe(4);
  expect(away.find((one) => one.text === '가')!.colour).toBe('rgb(205,214,244)');
});

test('signs side by side reach the font together, but not over the cursor, another colour or a letter; calt off parts them', async () => {
  const seen = await screen(mocha, 'a => b \x1b[31m!\x1b[32m=\x1b[0m ==='), away = { look: mocha };
  expect(texts(draw(seen, away)).filter((one) => one !== ' ')).toEqual(['a', '=>', 'b', '!', '=', '===']);
  expect(texts(draw(await screen(mocha, '===\x1b[2G'), away))).toEqual(['=', '=', '=']);
  expect(texts(draw(seen, { look: { ...mocha, ligatures: false } }))).not.toContain('=>');
});

test('adjust-cell-height: percent or pixels', () => { expect([adjusted(20, '20%'), adjusted(20, '-2'), adjusted(20, null), adjusted(20, '-99%')]).toEqual([24, 18, 20, 1]); });
