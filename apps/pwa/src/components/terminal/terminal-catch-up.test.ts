import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { GhosttyRuntime, GhosttyTerminalCore } from './ghostty/core';
import { newShellLine, TerminalCatchUp } from './terminal-catch-up';

const follow = () => { const screen: string[] = []; return { screen, c: new TerminalCatchUp((data) => screen.push(data)) }; };

test('output that comes before the answer waits, and what the answer already had is not written again', () => {
  const { screen, c } = follow();
  c.connecting();
  c.output({ data: 'abc', from: 0, at: 3 });
  c.output({ data: 'defgh', from: 3, at: 8 });
  c.output({ data: 'ij', from: 8, at: 10 });
  expect(screen).toEqual([]);
  c.goOnFrom({ shell: 's', at: 5 });
  expect(screen).toEqual(['fgh', 'ij']);
  expect(c.readUpTo).toEqual({ shell: 's', at: 10 });
});

test('a piece with older output left out is written whole, since it draws the screen itself', () => {
  const { screen, c } = follow();
  c.goOnFrom({ shell: 's', at: 5 });
  c.output({ data: 'painted', at: 900 });
  c.output({ data: 'old', at: 800 });
  expect(screen).toEqual(['painted']);
});

test('a line lost before the answer asks again from the same place', () => {
  const { screen, c } = follow();
  c.goOnFrom({ shell: 's', at: 5 });
  c.connecting();
  c.output({ data: 'xy', from: 5, at: 7 });
  c.connecting();
  expect(c.readUpTo).toEqual({ shell: 's', at: 5 });
  c.goOnFrom({ shell: 's', at: 7 });
  expect(screen).toEqual([]);
});

test('an older daemon that does not count: everything is written as it comes', () => {
  const { screen, c } = follow();
  c.connecting();
  c.output({ data: 'a' });
  c.goOnFrom(null);
  c.output({ data: 'b', at: 2, from: 1 });
  expect(screen).toEqual(['a', 'b']);
});

const ROWS = 10;
/** A real terminal with `lines` of old text; the program in it may have taken the whole screen. */
function terminal(lines: number, program = '') {
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(readFileSync(new URL('../../../public/libghostty/ghostty-vt.wasm', import.meta.url))), 40, ROWS);
  core.write(Array.from({ length: lines }, (_, i) => `old${i + 1}\r\n`).join('') + program);
  const all = () => {
    const out: string[] = [];
    for (let y = 0; y < core.scrollbar().total; y += ROWS) { core.scrollViewport(-1e6); core.scrollViewport(y); const at = core.scrollbar().offset; core.snapshot().rowData.forEach((r, i) => { out[at + i] = r.text.trim(); }); }
    core.scrollViewport('bottom');
    return out.filter(Boolean);
  };
  const { offset, total, len } = core.scrollbar();
  return { core, all, view: { rows: ROWS, snapshot: () => core.snapshot(), buffer: { active: { type: program ? 'alternate' : 'normal', viewportY: offset, baseY: total - len } } } };
}

for (const lines of [0, 3, 30]) {
  test(`a Windows console starts at the top of the screen and overwrites none of ${lines} old lines`, () => {
    const { core, all, view } = terminal(lines);
    core.write(newShellLine(view, 'NEW', true));
    core.write('\x1b[2J\x1b[H\x1b[1;1Hprompt>\x1b[2;1Hsecond\x1b[K');
    expect(all()).toEqual([...Array.from({ length: lines }, (_, i) => `old${i + 1}`), 'NEW', 'prompt>', 'second']);
  });
  test(`elsewhere the new shell goes on under ${lines} old lines`, () => {
    const { core, all, view } = terminal(lines);
    core.write(newShellLine(view, 'NEW', false));
    core.write('prompt>');
    expect(all()).toEqual([...Array.from({ length: lines }, (_, i) => `old${i + 1}`), 'NEW', 'prompt>']);
  });
}

test('a program that had the whole screen is gone with its shell: the text before it is back', () => {
  for (const fixedRows of [true, false]) {
    const { core, all, view } = terminal(3, '\x1b[?1049h\x1b[2;5r\x1b[?1000h\x1b[Heditor');
    core.write(newShellLine(view, 'NEW', fixedRows));
    core.write('prompt>');
    expect(all()).toEqual(['old1', 'old2', 'old3', 'NEW', 'prompt>']);
  }
});
