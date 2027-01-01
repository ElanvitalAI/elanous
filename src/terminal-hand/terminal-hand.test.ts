import { describe, expect, test } from 'bun:test';
import { boxHolds, boxOf, readBox, type ScreenCells } from './box.js';
import { PreviewTerminal } from '../preview/terminal.js';
import { posixFront } from './front.js';
import { notePersonKeys, personKeys } from './person-keys.js';
import { paneStatus } from '../els/pane-status.js';
import { writeLine } from './write-line.js';

const unsent = (...pieces: string[]): boolean => { const tile = {}; for (const piece of pieces) notePersonKeys(tile, piece); return personKeys(tile).unsent; };

describe('person keys', () => {
  test('a half line stays until it is sent, wiped or deleted', () => {
    expect(unsent('git sta')).toBe(true);
    expect(unsent('git sta', '\r')).toBe(false);
    expect(unsent('git sta', '\x03')).toBe(false);
    expect(unsent('ab', '\x7f', '\x7f')).toBe(false);
    expect(unsent('한')).toBe(true);
  });
  test('a pasted line break or Shift+Enter is not a send', () => {
    expect(unsent('\x1b[200~one\rtwo\x1b[201~')).toBe(true);
    expect(unsent('one', '\x1b\r')).toBe(true);
  });
  test('an older line brought back with the arrow is text nobody can count', () => {
    expect(unsent('\x1b[A')).toBe(true);
    expect(unsent('\x1b[A', '\r')).toBe(false);
  });
  test('what a terminal page answers by itself is nobody\'s typing', () => {
    const tile = {};
    for (const own of ['\x1b[12;3R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[I', '\x1b[O', '\x1b[<0;10;5M', '\x1b]11;rgb:0000/0000/0000\x1b\\', '\x1b]10;rgb:ff/ff/ff\x07', '\x1b[?2026;2$y', '\x1b[?0u']) notePersonKeys(tile, own);
    expect(personKeys(tile)).toEqual({ unsent: false, at: 0 });
  });
});

/** `~x~` = drawn dim. */
const cells = (rows: string[], row: number, col: number): ScreenCells => ({
  rows: rows.map((one) => ({ text: one.replaceAll('~', ''), firm: one.replace(/~([^~]*)~/gu, (_, dim: string) => ' '.repeat(dim.length)) })), cursor: { row, col },
});

describe('the box of an agent CLI', () => {
  const CODEX = '›', CLAUDE = '❯|│\\s*>';
  test('a dim hint is an empty box, for Codex and for Claude Code', () => {
    expect(readBox(cells(['', '› ~Ask Codex to do anything~', '', '  ~model~'], 1, 2), CODEX)).toEqual({ state: 'empty', text: '' });
    expect(readBox(cells(['─────', '❯ ~Try "how do I log an error?"~', '─────', ' status'], 1, 2), CLAUDE)).toEqual({ state: 'empty', text: '' });
  });
  test('eln in a small tile: its status stands right under the box', () => {
    expect(readBox(cells(['─────', '❯', 'hello · gpt', 'Enter send · Esc cancel'], 1, 2), CLAUDE)).toEqual({ state: 'empty', text: '' });
    expect(readBox(cells(['❯ first', '  second', 'hello · gpt'], 0, 2), CLAUDE).text).toBe('first\nsecond');
  });
  test('typed text is text, over several rows too', () => {
    const box = readBox(cells(['› fix the first', '  and the second', '', '  model'], 1, 16), CODEX);
    expect(box).toEqual({ state: 'text', text: 'fix the first\nand the second' });
    expect(boxHolds(box, 'fix the first and the second')).toBe(true);
    expect(boxHolds(box, 'and the second')).toBe(false);
  });
  test('a menu never reads as an empty box', () => {
    expect(readBox(cells(['Trust this folder?', '❯ No, exit', '  Yes, I trust this folder'], 1, 0), CLAUDE).state).toBe('text');
    expect(readBox(cells(['Update available', '› 1. Update now', '  2. Skip'], 1, 0), CODEX).state).toBe('text');
  });
  test('no box, a cursor elsewhere, no rule for the program: unknown', () => {
    expect(readBox(cells(['Loading'], 0, 0), CODEX).state).toBe('unknown');
    expect(readBox(cells(['› ', 'other', 'rows'], 2, 9), CODEX).state).not.toBe('empty');
    expect(readBox(cells(['❯ '], 0, 2), undefined).state).toBe('unknown');
  });
});

// Rows and cursor as read on a Windows 11 tile with Claude Code 2.1.358 (1 January 2027).
describe('the box of Claude Code on Windows, where the cursor tells nothing', () => {
  const rule = '─'.repeat(40), status = '  ⏵⏵ auto mode on (shift+tab to cycle)';
  const on = (rows: string[], platform: NodeJS.Platform = 'win32', row = rows.length - 1, col = 119) => boxOf(cells(rows, row, col), 'claude', platform);
  test('an empty box is empty, typed text is text, over several rows too', () => {
    expect(on(['● Done.', rule, '❯', rule, status])).toEqual({ state: 'empty', text: '' });
    expect(on([rule, '❯', rule, status], 'win32', 1)).toEqual({ state: 'empty', text: '' }); // wiped: the cursor stays at the right edge
    expect(on([rule, '❯ ~Try "how do I log an error?"~', rule, status]).state).toBe('empty');
    expect(on(['❯ an old order', rule, '❯ 안녕 half line', rule, status])).toEqual({ state: 'text', text: '안녕 half line' });
    // Read there too: the cursor stood below an older order, and that order with its answer was taken for the box.
    expect(on(['❯ Order 1', '', '● Done.', rule, '❯ Order 2', rule, status], 'win32', 2, 7)).toEqual({ state: 'text', text: 'Order 2' });
    expect(on([rule, '❯ first', '  second', rule, status]).text).toBe('first\nsecond');
  });
  test('a menu, a question and half a frame stay unknown', () => {
    expect(on([rule, ' Trust this folder?', '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' enter to confirm']).state).toBe('unknown');
    expect(on(['▔'.repeat(40), '  Select model', '  ❯ 1. Default', '    2. Opus', '', '  ↑/↓ to navigate']).state).toBe('unknown');
    expect(on([rule, ' ❯ 1. Yes', rule, status]).state).toBe('unknown');
    expect(on(['❯', rule, status]).state).toBe('unknown');
  });
  test('elsewhere the cursor decides, as before', () => expect(on([rule, '❯', rule, status], 'darwin').state).toBe('unknown'));
});

describe('the program in front', () => {
  const rows = (front: number, args: string[]) => (pid: number) => (pid === 10 ? { ppid: 1, group: 10, front, args: ['-zsh'] } : pid === 20 ? { ppid: 10, group: 20, front, args } : null);
  test('names it from its own command line', () => {
    expect(posixFront(10, rows(10, ['vim']))).toBe('shell');
    expect(posixFront(10, rows(20, ['node', '/opt/homebrew/bin/codex', '-c', 'x=1']))).toBe('codex');
    expect(posixFront(10, rows(20, ['/Users/me/.local/bin/claude']))).toBe('claude');
    expect(posixFront(10, rows(20, ['ssh', 'server']))).toBe('other');
    expect(posixFront(99, rows(20, ['x']))).toBe('unknown'); // no such shell
    expect(posixFront(10, rows(30, []))).toBe('unknown'); // its first program is gone
    expect(posixFront(10, rows(20, []))).toBe('other'); // sudo: another user's program;
  });
});

describe('questions of today\'s CLIs are questions', () => {
  test('a menu above an open box (Claude Code, 12-31), and the same words in an old answer', () => {
    const read = (rows: string[]) => paneStatus({ pane: 'p', alive: true, exited: false, screen: rows.join('\n'), lastOutputAt: undefined, now: 0, kind: 'claude' }).state;
    const box = ['─────', '❯ ', '─────', ' work │ Opus', ' mshq 86', ' auto mode on (shift+tab to cycle)'];
    expect(read(['Teach auto mode?', ' ❯ 1. Yes', '   2. Not now', " 3. Don't show again", '', ' enter to confirm · esc to cancel', ...box])).toBe('blocked');
    expect(read(['The footer says enter to confirm · esc to cancel', ...box])).toBe('idle');
  });
  for (const [kind, foot] of [['claude', ' enter to confirm · esc to cancel'], ['codex', '  enter continue · esc skip'], ['codex', ' enter continue · esc back'], ['claude', ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel']] as const) {
    test(foot.trim(), () => {
      const status = paneStatus({ pane: 'p', alive: true, exited: false, screen: ['Something is asked', '', '❯ 1. Yes', '  2. No', '', foot].join('\n'), lastOutputAt: undefined, now: 0, kind });
      expect(status).toMatchObject({ state: 'blocked', waitsFor: 'approval' });
    });
  }
});

test.skipIf(process.platform === 'win32')('a stop that comes during the last look leaves the line without its Enter', async () => {
  const tile = new PreviewTerminal({ cwd: process.cwd(), cols: 80, rows: 10, useRegistry: true, shell: '/bin/sh', env: {} });
  tile.start();
  try {
    let asked = 0;
    const wrote: string[] = [], door = { get isAlive() { return tile.isAlive; }, get shellPid() { return tile.shellPid; }, cellsNow: () => tile.cellsNow(), write: (text: string) => { wrote.push(text); return true; } };
    const say = () => writeLine(door, 'echo no', { aborted: () => (asked += 1) > 2 });
    let answer = await say();
    while (answer.state === 'held') { await Bun.sleep(200); answer = await say(); } // the shell is just starting
    expect(answer).toEqual({ state: 'unsure' });
    expect(wrote).toEqual(['echo no']);
  } finally { tile.stop(); }
}, 20_000);
