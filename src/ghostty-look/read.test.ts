import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseColour } from './colours.js';
import { asLook, GHOSTTY_DEFAULT_LOOK, type GhosttyReading } from './look.js';
import { ghosttyPlaces, readPlainFile } from './places.js';
import { parseTheme, readGhostty, type GhosttyPlaces } from './read.js';
import { keysThatAre, keySupport, type KeySupport } from './support.js';
import { bundledTheme, THEME_NAMES, withTheme } from './themes.js';

const HOME = '/home/person', OWN = `${HOME}/.config/ghostty`;
const places: GhosttyPlaces = ghosttyPlaces({ platform: 'darwin', home: HOME, env: {} });
const reading = (files: Record<string, string>, from = places): GhosttyReading => readGhostty(from, (path) => files[path] ?? null);
const config = (text: string, more: Record<string, string> = {}): GhosttyReading => reading({ [`${OWN}/config`]: text, ...more });
const why = (r: GhosttyReading): string[] => r.leftOut.map((one) => `${one.line} ${one.key} ${one.why}`);

const REAL = `# look
theme = "Catppuccin Mocha"
palette = 8=#7f849c
palette = 0=#6c7086
minimum-contrast = 3
faint-opacity = 0.7
font-family = "JetBrainsMono Nerd Font"
font-family = "D2Coding"
font-size = "14"
window-padding-x = 10
window-padding-y = 10
background-opacity = 0.95
background-blur = true
font-feature = liga, calt, dlig
macos-option-as-alt = left
clipboard-read = allow
keybind = shift+enter=text:\\x1b\\r
command = /bin/zsh --login
env = TOKEN=not-for-anybody
`;

test('a real config: theme, the two changed colours over it, fonts in order, transparency', () => {
  const r = config(REAL);
  expect(r).toMatchObject({ found: true, files: ['config'] });
  expect(r.dark).toMatchObject({
    theme: 'Catppuccin Mocha', background: '#1e1e2e', foreground: '#cdd6f4', cursorColor: '#f5e0dc', cursorText: '#1e1e2e', selectionBackground: '#f5e0dc',
    minimumContrast: 3, faintOpacity: 0.7, fontFamily: ['JetBrainsMono Nerd Font', 'D2Coding'], fontSize: 14, ligatures: true,
    paddingX: [10, 10], paddingY: [10, 10], backgroundOpacity: 0.95, backgroundBlur: 20,
  });
  expect([0, 1, 8, 15].map((n) => r.dark.palette[n])).toEqual(['#6c7086', '#f38ba8', '#7f849c', '#a6adc8']);
  expect(r.light).toEqual(r.dark);
  expect(why(r)).toEqual(['14 font-feature partly', '15 macos-option-as-alt not-yet', '16 clipboard-read clipboard', '17 keybind not-yet', '18 command starts-programs', '19 env starts-programs']);
});

test('what is left out is named by its key only: no value, no path leaves the reader', () => {
  const text = JSON.stringify(config(`${REAL}a line with a secret\nSECRET_word = 1\nconfig-file = /private/place/more\n`));
  for (const secret of ['TOKEN', 'not-for-anybody', '/bin/zsh', 'secret', 'SECRET', '/private', HOME]) expect(text).not.toContain(secret);
});

// The expected values of this test are what Ghostty 1.4.0 itself answers (`ghostty +show-config`) for the same four files.
test('hard lines give what Ghostty itself makes of them', () => {
  const r = config(`   # indented comment
background = "#111"
foreground = red # not a comment
foreground = DarkSlateGray1
palette = 0x1F=#abc
palette = 0b11=rgb:ff/80/0
palette = 256=#ffffff
palette = 7 = rgbi:0.5/0.25/1
palette=4
minimum-contrast = 40
faint-opacity = 1.5
font-family = "A Font"
font-family = ""
font-family = D
font-size = "13.5"
nonsense-key = 1
config-file = sub/one
config-file = ?sub/none
config-file = sub/missing
theme = light:mine,dark:"Rose Pine"
window-padding-x = 3 , 7
window-padding-y = 3,4,5
cursor-style = bar
cursor-color = cell-foreground
background-blur = 30
bold-color = bright
background-opacity = .5
adjust-cell-height = 20%
selection-background =
cursor-text = #123456
cursor-text =
background-opacity-cells
`, {
    [`${OWN}/sub/one`]: 'background = #222222\r\nconfig-file = ../sub/two\r\nconfig-file = one\r\nfont-family = E\r\n',
    [`${OWN}/sub/two`]: 'cursor-opacity = 0.4\npalette = 9=#999999\n',
    [`${OWN}/themes/mine`]: 'background = #ffffff\ncursor-text = #00ff00\ncommand = /bin/evil\nfont-family = T\n',
    [`${OWN}/config.ghostty`]: 'background = #333333\npalette = 5=#050505\ntheme = Dracula\n',
  });
  expect(r.files).toEqual(['config', 'config.ghostty', 'one', 'two']);
  expect(r.dark).toMatchObject({
    theme: 'Dracula', background: '#222222', foreground: '#97ffff', selectionForeground: '#ffffff', selectionBackground: null, minimumContrast: 21, faintOpacity: 1,
    cursorColor: 'cell-foreground', cursorText: null, cursorOpacity: 0.4, cursorShape: 'bar', backgroundOpacity: 0.5, backgroundOpacityCells: true, backgroundBlur: 30,
    paddingX: [3, 7], paddingY: [2, 2], boldColor: 'bright', fontFamily: ['D', 'E'], fontSize: 13.5, cellHeight: '20%',
  });
  expect([3, 4, 5, 7, 9, 31].map((n) => r.dark.palette[n])).toEqual(['#ff8000', '#bd93f9', '#050505', '#7f3fff', '#999999', '#aabbcc']);
  expect(why(r)).toEqual(['19 config-file file-missing', '3 config-file file-loop', '3 foreground bad-value', '7 palette bad-value', '9 palette bad-value', '16 nonsense-key unknown', '22 window-padding-y bad-value']);
});

test('light and dark each get their own theme; one side alone is wrong', () => {
  const r = config('theme = dark:Dracula,light:mine\nforeground = #010101\n', { [`${OWN}/themes/mine`]: 'background = #fefefe\nforeground = #020202\nfont-family = T\n' });
  expect([r.light.background, r.light.foreground, r.light.theme, r.light.fontFamily]).toEqual(['#fefefe', '#010101', 'mine', ['T']]);
  expect([r.dark.background, r.dark.foreground, r.dark.theme]).toEqual(['#282a36', '#010101', 'Dracula']);
  expect([parseTheme('light:A'), parseTheme('dark:A,light:'), parseTheme('A=B'), parseTheme(' Rose Pine ')]).toEqual([null, null, null, { light: 'Rose Pine', dark: 'Rose Pine' }]);
});

test('a theme is looked for by its name in the two places, never by a path with dots; a missing one leaves the rest standing', () => {
  const app = '/Applications/Ghostty.app/Contents/Resources/ghostty/themes/Night';
  expect(config('theme = Night', { [app]: 'background = #0a0a0a' }).dark.background).toBe('#0a0a0a');
  expect(config('theme = Night', { [app]: 'background = #0a0a0a', [`${OWN}/themes/Night`]: 'background = #0b0b0b' }).dark.background).toBe('#0b0b0b');
  expect(config('theme = ~/x/Night', { [`${HOME}/x/Night`]: 'background = #0c0c0c' }).dark).toMatchObject({ background: '#0c0c0c', theme: 'Night' });
  const lost = config('theme = ../secret\nforeground = #123123', { [`${OWN}/secret`]: 'background = #0d0d0d' });
  expect(lost.dark).toMatchObject({ theme: null, background: GHOSTTY_DEFAULT_LOOK.background, foreground: '#123123' });
  expect(why(lost)).toEqual(['1 theme theme-missing']);
});

test('the files of the Mac come last; an empty file, no file and a file without end', () => {
  const support = `${HOME}/Library/Application Support/com.mitchellh.ghostty/config.ghostty`;
  expect(config('font-size = "14"\nbackground = #111111', { [support]: 'background = #222222' })).toMatchObject({ files: ['config', 'config.ghostty'], dark: { background: '#222222', fontSize: 14 } });
  expect(reading({ [`${OWN}/config`]: '' }).found).toBe(false);
  expect(reading({})).toMatchObject({ found: false, files: [], leftOut: [] });
  const endless = readGhostty(places, (path) => (path.startsWith(OWN) ? `config-file = ${path}x\n` : null));
  expect(endless.files.length).toBeLessThan(40);
  expect(endless.leftOut.at(-1)?.why).toBe('file-refused');
});

test('a font name that could be more than a name is not taken', () => {
  const r = config('font-family = a"; background: url(x)\nfont-family = \'x\'\nfont-family = 나눔고딕 코딩\n');
  expect(r.dark.fontFamily).toEqual(['나눔고딕 코딩']);
});

test('font-feature: the joined signs go off with calt; other features are said to be missing', () => {
  expect(config('font-feature = -calt').dark.ligatures).toBe(false);
  expect(config('font-feature = -calt, -liga, -dlig')).toMatchObject({ dark: { ligatures: false }, leftOut: [{ why: 'partly' }] });
  expect(config('font-feature = -calt\nfont-feature = "calt" on').dark.ligatures).toBe(true);
  expect(config('font-feature = -calt\nfont-feature =').dark.ligatures).toBe(true);
});

test('colours in every form Ghostty reads', () => {
  const read = (texts: string[]) => texts.map(parseColour);
  expect(read(['#abc', 'abc', '#0a0B0c', '0a0B0c', '#fff000fff', '#ffff0000ffff', 'rgb:f/80/ffff', 'Light Goldenrod', ' navy '])).toEqual(['#aabbcc', '#aabbcc', '#0a0b0c', '#0a0b0c', '#ff00ff', '#ff00ff', '#ff80ff', '#eedd82', '#000080']);
  expect(read(['', '#', '#12', '#12345', '12345', 'abcd', 'rgb:1/2', 'rgbi:2/0/0', 'no such colour'])).toEqual(Array(9).fill(null));
});

test('a look from the page is checked again: wrong parts fall back, no look without its two colours', () => {
  const good = config(REAL).dark;
  expect(asLook(JSON.parse(JSON.stringify(good)))).toEqual(good);
  expect(asLook({ ...good, palette: { 300: '#000000', 1: 'url(x)' }, fontFamily: ['a"b', 'ok', 3], fontSize: 1e9, paddingX: 'x', cursorShape: 'star', backgroundOpacity: -2, cellHeight: '1em' }))
    .toMatchObject({ palette: {}, fontFamily: ['ok'], fontSize: 72, paddingX: [2, 2], cursorShape: 'block', backgroundOpacity: 0, cellHeight: null });
  for (const bad of [null, 1, [], {}, { background: 'red', foreground: '#ffffff' }]) expect(asLook(bad)).toBeNull();
});

test('the themes of the list are whole, and the same as a theme and as a choice', () => {
  expect(THEME_NAMES.length).toBeGreaterThan(5);
  for (const name of THEME_NAMES) {
    const chosen = withTheme(GHOSTTY_DEFAULT_LOOK, name);
    expect(Object.keys(chosen.palette).length).toBe(16);
    expect(asLook(chosen)).toEqual(chosen);
    expect(config(`theme = ${name}\nfont-size = "13"`).dark).toEqual(chosen);
  }
  expect(bundledTheme('no such theme')).toBeNull();
});

test('programs, the clipboard and the terminal\'s name are never taken over', () => {
  for (const key of ['command', 'initial-command', 'env', 'term', 'input']) expect(keySupport(key)).toBe('starts-programs');
  for (const key of ['clipboard-read', 'clipboard-write', 'copy-on-select']) expect(keySupport(key)).toBe('clipboard');
  expect([keySupport('window-future-key'), keySupport('no-such-key')]).toEqual(['own-app', 'unknown']);
});

test('the table of the document says the same as the program', () => {
  const doc = readFileSync(new URL('../../docs/conductor/TERMINAL-LOOK.md', import.meta.url), 'utf8');
  for (const support of ['yes', 'partly', 'not-yet', 'starts-programs', 'clipboard', 'own-app'] satisfies KeySupport[]) {
    const row = doc.split('\n').find((line) => line.startsWith(`| \`${support}\` |`)) ?? '';
    expect([...(row.split('|')[3] ?? '').matchAll(/`([a-z0-9-]+)`/g)].map((one) => one[1]!).sort()).toEqual([...keysThatAre(support)].sort());
  }
});

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
test('files on the disk: found under XDG_CONFIG_HOME, only plain ones of a sane size are opened', () => {
  const home = mkdtempSync(join(tmpdir(), 'ghostty-look-')); made.push(home);
  const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
  put(join(home, 'xdg/ghostty/config'), 'theme = own\nconfig-file = big\nconfig-file = folder\n');
  put(join(home, 'xdg/ghostty/themes/own'), 'background = #0e0e0e\n');
  put(join(home, 'xdg/ghostty/big'), '#'.repeat(1_100_000));
  mkdirSync(join(home, 'xdg/ghostty/folder'));
  const r = readGhostty(ghosttyPlaces({ platform: 'linux', home, env: { XDG_CONFIG_HOME: join(home, 'xdg') } }), readPlainFile);
  expect(r.dark).toMatchObject({ background: '#0e0e0e', fontSize: 12 });
  expect(why(r)).toEqual(['2 config-file file-refused', '3 config-file file-refused']);
  expect(readPlainFile(join(home, 'nothing'))).toBeNull();
});
