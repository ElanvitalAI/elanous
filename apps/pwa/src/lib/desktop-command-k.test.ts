import { describe, expect, test } from 'bun:test';
import { commandItems, filterCommands, nextAttention } from './desktop-command-k';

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
