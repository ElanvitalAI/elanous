import { describe, expect, test } from 'bun:test';
import { commandItems, filterCommands, nextAttention, paletteKeyLabel } from './desktop-command-k';

describe('desktop command palette', () => {
  test('offers visible menu routes, projects and actionable decisions', () => {
    const items = commandItems(
      [{ label: 'Home', route: '/home', accelerator: 'CmdOrCtrl+0' }],
      [{ id: 'a b', name: 'Atlas' }],
      [{ id: 'd1', title: 'Ship?', options: [{ id: 'yes', label: 'Ship' }] }],
    );
    expect(items.map(({ label, href, shortcut }) => ({ label, href, shortcut }))).toEqual([
      { label: 'Home', href: '/home', shortcut: 'CmdOrCtrl+0' },
      { label: 'Atlas', href: '/chat/?project=a%20b', shortcut: undefined },
      { label: 'Ship?', href: '/home/#decision-d1', shortcut: undefined },
    ]);
    expect(filterCommands(items, 'atl').map(x => x.label)).toEqual(['Atlas']);
    expect(nextAttention(items, '/home/#decision-d1')?.label).toBe('Ship?');
    expect(nextAttention([], '')).toBeNull();
  });
});

test('the palette chip names the key this computer has — ⌘K on a Mac, Ctrl+K on Windows/Linux (12-12 Windows run)', () => {
  expect(paletteKeyLabel('MacIntel')).toBe('⌘K');
  expect(paletteKeyLabel('Win32')).toBe('Ctrl+K');
  expect(paletteKeyLabel('Linux x86_64')).toBe('Ctrl+K');
  expect(paletteKeyLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/39')).toBe('Ctrl+K');
});
