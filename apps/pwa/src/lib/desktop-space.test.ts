import { describe, expect, test } from 'bun:test';
import { chatSwitchFor } from './project-chat-list';
import { adoptOpenedTerminal, cellLayoutPolicy, defaultCellState, openCell } from './cell-layout';
import {
  desktopSpaceCells,
  projectDesktopUrl,
  desktopModeEntry,
  desktopModeTransition,
  initialDesktopMode,
  requestedTerminalCount,
  desktopSpaceFocus,
  isDesktopSpaceToggleKey,
  loadDesktopSpace,
  saveDesktopSpace,
  toggleDesktopSpace,
} from './desktop-space';

describe('desktop spaces', () => {
  test('defaults to Chat and toggles in both directions', () => {
    expect(loadDesktopSpace(null, null)).toBe('chat');
    expect(toggleDesktopSpace('chat')).toBe('terminal');
    expect(toggleDesktopSpace('terminal')).toBe('chat');
    const key = { key: '`', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
    expect(isDesktopSpaceToggleKey(key)).toBe(true);
    expect(isDesktopSpaceToggleKey({ ...key, altKey: true })).toBe(false);
  });

  test('remembers the space independently for each project', () => {
    const entries = new Map<string, string>();
    const memory = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
    };
    saveDesktopSpace(memory, null, 'terminal');
    saveDesktopSpace(memory, 'alpha', 'terminal');
    saveDesktopSpace(memory, 'beta', 'chat');
    expect(loadDesktopSpace(memory, null)).toBe('terminal');
    expect(loadDesktopSpace(memory, 'alpha')).toBe('terminal');
    expect(loadDesktopSpace(memory, 'beta')).toBe('chat');
    expect(loadDesktopSpace(memory, 'gamma')).toBe('chat');
    expect(initialDesktopMode(memory, 'alpha', null, true)).toBe('chat');
    expect(initialDesktopMode(memory, 'beta', 'terminal')).toBe('terminal');
    expect(loadDesktopSpace(memory, 'alpha')).toBe('terminal');
  });

  test('switching projects restores the target mode instead of propagating Terminal', () => {
    const entries = new Map<string, string>();
    const memory = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); } };
    saveDesktopSpace(memory, 'alpha', 'terminal');
    saveDesktopSpace(memory, 'beta', 'chat');
    const move = chatSwitchFor('alpha', 'beta', 'session');
    if (move.kind !== 'load') throw new Error(`unexpected move: ${move.kind}`);
    const url = new URL(move.url, 'http://device');
    projectDesktopUrl(url);
    expect(initialDesktopMode(memory, 'beta', desktopModeEntry(url.searchParams.get('mode')))).toBe('chat');
    const explicit = projectDesktopUrl(new URL(move.url, 'http://device'), false, 'terminal');
    expect(initialDesktopMode(memory, 'beta', desktopModeEntry(explicit.searchParams.get('mode')))).toBe('terminal');
    expect(projectDesktopUrl(new URL(move.url, 'http://device'), true).searchParams.has('new-chat')).toBe(true);
    expect(chatSwitchFor('alpha', 'alpha', 'session').kind).toBe('switch');
  });

  test('split and structured terminal requests switch, and Back to chat returns', () => {
    expect(desktopModeTransition('chat', { kind: 'split' })).toBe('terminal');
    const count = requestedTerminalCount({ count: 3 });
    expect(count).toBe(3);
    expect(desktopModeTransition('chat', { kind: 'request-terminals', count: count! })).toBe('terminal');
    expect(desktopModeTransition('terminal', { kind: 'back' })).toBe('chat');
    expect(desktopModeTransition('terminal', { kind: 'new-chat' })).toBe('chat');
    for (const count of [0, -1, 1.5, Infinity, '3']) expect(requestedTerminalCount({ count })).toBeNull();
  });

  test('a PTY created by Elan or a mission never changes mode', () => {
    for (const mode of ['chat', 'terminal'] as const) {
      expect(desktopModeTransition(mode, { kind: 'pty-opened' })).toBe(mode);
    }
  });

  test('focus-cell opens Terminal and focuses the existing cell for that session', () => {
    const policy = cellLayoutPolicy();
    const mint = () => 'chat-main';
    const base = defaultCellState(policy, mint);
    const terminal = { id: 'terminal-cell', kind: 'terminal', terminalId: 'split-123', launcher: 'shell' } as const;
    const state = { ...openCell(base, terminal, policy), focus: base.focus };
    expect(desktopSpaceCells('chat', state.cells)).toEqual(base.cells);
    const destination = desktopSpaceFocus({ sessionId: 'split-123' });
    expect(destination).toEqual({ space: 'terminal', sessionId: 'split-123' });
    const focused = adoptOpenedTerminal(state, destination!.sessionId, policy, mint);
    expect(focused.focus).toBe('terminal-cell');
    expect(desktopSpaceCells(destination!.space, focused.cells)).toEqual([terminal]);
    expect(desktopSpaceFocus({ sessionId: '../other' })).toBeNull();
  });
});
