import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyCenterTerminalAction,
  centerTerminalPolicy,
  centerTerminalStorageKey,
  clampTerminalRatio,
  folderBasename,
  isCenterTerminalToggleKey,
  loadCenterTerminalState,
  parseCenterTerminalAction,
  parseCenterTerminalPolicy,
  ratioFromPointer,
  readCenterTerminalState,
  saveCenterTerminalState,
} from './center-terminal-split';

const REPO = join(import.meta.dir, '..', '..', '..', '..');
const POLICY = {
  defaultPlacement: 'bottom',
  ratio: 0.4,
  minChatPx: 220, // 출처: #42327 desktop-panels-layout.yaml center.terminal.min_chat_px (a literal: the test stays independent)
  minTerminalPx: 120, // 출처: #42327 desktop-panels-layout.yaml center.terminal.min_terminal_px
  dividerPx: 6,
  storageKey: 'elanous.desktop.centerTerminal.v1',
} as const;
const CLOSED = { open: false, placement: 'bottom', ratio: 0.4, terminalId: null } as const;

describe('policy', () => {
  test('the repo pack reads the same as text and as the bundled object', () => {
    expect(centerTerminalPolicy()).toEqual(POLICY);
    expect(parseCenterTerminalPolicy(readFileSync(join(REPO, 'graphs', 'policies', 'desktop-panels-layout.yaml'), 'utf8'))).toEqual(POLICY);
  });
  test('a malformed pack names the field', () => {
    expect(() => parseCenterTerminalPolicy('version: 2')).toThrow('version must be 1');
    expect(() => parseCenterTerminalPolicy('version: 1\ncenter: {}')).toThrow('center.terminal must be a map');
    expect(() => parseCenterTerminalPolicy('version: 1\ncenter:\n  terminal: { default_placement: top, ratio: 0.4, storage_key: k, min_chat_px: 1, min_terminal_px: 1, divider_px: 1 }')).toThrow('default_placement');
    expect(() => parseCenterTerminalPolicy('version: 1\ncenter:\n  terminal: { default_placement: right, ratio: 1.5, storage_key: k, min_chat_px: 1, min_terminal_px: 1, divider_px: 1 }')).toThrow('ratio');
    expect(() => parseCenterTerminalPolicy('version: 1\ncenter:\n  terminal: { default_placement: right, ratio: 0.5, storage_key: k, min_chat_px: 0, min_terminal_px: 1, divider_px: 1 }')).toThrow('center.terminal.min_chat_px');
  });
});

describe('per-project memory', () => {
  test('one key per project, «none» without one', () => {
    expect(centerTerminalStorageKey(POLICY, 'p-42')).toBe('elanous.desktop.centerTerminal.v1.p-42');
    expect(centerTerminalStorageKey(POLICY, null)).toBe('elanous.desktop.centerTerminal.v1.none');
    expect(centerTerminalStorageKey(POLICY, '  ')).toBe('elanous.desktop.centerTerminal.v1.none');
  });
  test('bad JSON and bad fields fall back to closed, bottom, 0.4', () => {
    expect(readCenterTerminalState('{oops', POLICY)).toEqual(CLOSED);
    expect(readCenterTerminalState('{"open":"yes","placement":"top","ratio":7,"terminalId":"a b/c"}', POLICY)).toEqual(CLOSED);
    expect(readCenterTerminalState(null, POLICY)).toEqual(CLOSED);
  });
  test('save then load round-trips per project, and projects do not share', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
    saveCenterTerminalState(storage, POLICY, 'alpha', { open: true, placement: 'right', ratio: 0.3, terminalId: 'split-abc' });
    expect(loadCenterTerminalState(storage, POLICY, 'alpha')).toEqual({ open: true, placement: 'right', ratio: 0.3, terminalId: 'split-abc' });
    expect(loadCenterTerminalState(storage, POLICY, 'beta')).toEqual(CLOSED);
  });
  test('a storage that throws keeps the defaults', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(loadCenterTerminalState(broken, POLICY, 'x')).toEqual(CLOSED);
    expect(() => saveCenterTerminalState(broken, POLICY, 'x', { open: true, placement: 'bottom', ratio: 0.4, terminalId: null })).not.toThrow();
  });
});

describe('geometry', () => {
  test('a ratio inside both minimums is kept', () => {
    // 806 px − 6 divider = 800 usable; 0.4 → 320 terminal, 480 chat.
    expect(clampTerminalRatio(0.4, 806, POLICY)).toBe(0.4);
  });
  test('the chat keeps 220 px and the terminal 120 px', () => {
    expect(clampTerminalRatio(0.9, 806, POLICY)).toBe(580 / 800);
    expect(clampTerminalRatio(0.05, 806, POLICY)).toBe(120 / 800);
  });
  test('too small for both: the chat wins', () => {
    // 306 − 6 = 300 usable; chat 220 → terminal 80.
    expect(clampTerminalRatio(0.5, 306, POLICY)).toBe(80 / 300);
  });
  test('pointer → ratio (pointer from the top / left)', () => {
    // pointer at 403 → chat 400 → terminal 400 of 800.
    expect(ratioFromPointer(403, 806, POLICY)).toBe(0.5);
    expect(ratioFromPointer(10, 806, POLICY)).toBe(580 / 800);
  });
});

describe('gestures', () => {
  const mint = () => 'split-new1';
  test('open mints a terminal; toggle hides but keeps it; close forgets it', () => {
    const opened = applyCenterTerminalAction(CLOSED, 'open', mint);
    expect(opened).toEqual({ open: true, placement: 'bottom', ratio: 0.4, terminalId: 'split-new1' });
    const hidden = applyCenterTerminalAction(opened, 'toggle', () => 'split-other');
    expect(hidden).toEqual({ open: false, placement: 'bottom', ratio: 0.4, terminalId: 'split-new1' });
    expect(applyCenterTerminalAction(hidden, 'toggle', () => 'split-other').terminalId).toBe('split-new1');
    expect(applyCenterTerminalAction(opened, 'close', mint)).toEqual(CLOSED);
  });
  test('page event details', () => {
    expect(parseCenterTerminalAction({ action: 'toggle' })).toBe('toggle');
    expect(parseCenterTerminalAction({ action: 'open' })).toBe('open');
    expect(parseCenterTerminalAction({ action: 'explode' })).toBeNull();
    expect(parseCenterTerminalAction(null)).toBeNull();
  });
  test('keys: Ctrl+` everywhere, ⌘J reserved for attention', () => {
    const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
      ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
    expect(isCenterTerminalToggleKey(k('`', { ctrlKey: true }), false)).toBe(true);
    expect(isCenterTerminalToggleKey(k('j', { metaKey: true }), true)).toBe(false);
    expect(isCenterTerminalToggleKey(k('j', { metaKey: true }), false)).toBe(false);
    expect(isCenterTerminalToggleKey(k('`', { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isCenterTerminalToggleKey(k('`'), false)).toBe(false);
  });
  test('folder title', () => {
    expect(folderBasename('/home/me/work/site')).toBe('site');
    expect(folderBasename('/')).toBe('/');
    expect(folderBasename(null)).toBe('');
  });
});
