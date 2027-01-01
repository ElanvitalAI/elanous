import { expect, test } from 'bun:test';
import {
  desktopEntryShown,
  desktopRailActions,
  desktopRailOwner,
  desktopRailRows,
  desktopRailScreen,
  desktopRailShown,
  parseDesktopMenuTree,
} from './desktop-menu-tree';
import { policy, tree } from './desktop-menu-tree.fixture';

// DESKTOP-RAIL-EMOJI-MENU · ROOMS-PWA-VIEW · DESKTOP-BROWSER-RAIL: the emoji rail, Rooms, Browser action and owners.
// Expectations are written out here, not read back from the policy (rule 11).

test('Rooms is listed for everyone and opens from the rail (ROOMS-PWA-VIEW · DESKTOP-RAIL-EMOJI-MENU)', () => {
  expect(tree.rail.find((entry) => entry.route === '/rooms')?.label).toBe('Rooms');
  expect(tree.rail.find((entry) => entry.route === '/rooms')?.disabled).toBeUndefined();
  expect(desktopRailShown(tree, '/rooms', { advanced: false })).toBe(true);
  expect(desktopRailShown(tree, '/rooms', { advanced: false, enterprise: true })).toBe(true);
  // enterprise never reveals an entry that does not list it.
  expect(desktopRailShown(tree, '/editor', { advanced: false, enterprise: true })).toBe(false);
  // The reveal rule stays: a hidden entry listing enterprise comes back for an enterprise member or with advanced.
  const hidden = { id: 'x', label: 'X', visible: false, requires: ['advanced', 'enterprise'] as const };
  expect(desktopEntryShown({ ...hidden, requires: [...hidden.requires] }, { advanced: false })).toBe(false);
  expect(desktopEntryShown({ ...hidden, requires: [...hidden.requires] }, { advanced: false, enterprise: true })).toBe(true);
  expect(desktopEntryShown({ ...hidden, requires: [...hidden.requires] }, { advanced: true })).toBe(true);
});

test('the Browser rail item is an action on the cells page for everyone, never a screen route (DESKTOP-BROWSER-RAIL · 12-06 16:5x)', () => {
  expect(desktopRailActions(tree, { advanced: false }).map((a) => [a.id, a.label, a.action, a.route, a.icon, a.shortcut])).toEqual([['browser', 'Browser', 'open-browser', '/chat', 'globe', '⌘⇧B']]);
  expect(desktopRailScreen(tree, '/chat')?.id).toBe('chats');
  const bad = structuredClone(policy) as Record<string, any>;
  bad.rail.find((r: { id: string }) => r.id === 'browser').action = 'open-everything';
  expect(() => parseDesktopMenuTree(bad)).toThrow(/not a known rail action/);
});

// DESKTOP-RAIL-EMOJI-MENU (polish goal · Figma xq2JyLt9… 5:55 · 11:75) — written out here, not read back from the policy.
test('the rail is emoji items in order — Bots and Rooms open, Settings at the bottom', () => {
  const rows = desktopRailRows(tree, { advanced: false });
  expect([...rows.top, ...rows.bottom].map((row) => [row.entry.emoji, row.entry.label, row.entry.disabled === true])).toEqual([
    ['🏠', 'Home', false], ['💬', 'Chat', false], ['🤖', 'Bots', false], ['🖥️', 'Terminal', false], ['🌐', 'Browser', false], ['🎨', 'Design', false],
    ['🏢', 'Rooms', false], ['🔖', 'Saved things', false], ['🧩', 'Apps', false], ['🗂️', 'Utilities', false], ['⏰', 'Automations', false], ['🔧', 'Settings', false],
  ]);
  expect(rows.bottom.map((row) => row.entry.id)).toEqual(['settings']);
  // The Browser row is still the one action (never a screen).
  expect(rows.top.find((row) => row.entry.id === 'browser')?.entry.action).toBe('open-browser');
});

test('older destinations stay inside Home · Chat · Design · Apps · Settings (Figma E) and light their owner', () => {
  const rows = desktopRailRows(tree, { advanced: false });
  const inside = Object.fromEntries([...rows.top, ...rows.bottom].filter((row) => row.inside.length > 0).map((row) => [row.entry.id, row.inside.map((e) => e.route)]));
  expect(inside).toEqual({ home: ['/overview', '/work', '/copilot'], chats: ['/project'], design: ['/design-check'], apps: ['/agents'], settings: ['/space'] });
  expect(['/overview', '/work', '/copilot', '/bots', '/project', '/design-check', '/agents', '/space', '/home', '/rooms', '/design'].map((route) => desktopRailOwner(tree, route)?.id))
    .toEqual(['home', 'home', 'home', 'bots', 'chats', 'design', 'apps', 'settings', 'home', 'rooms', 'design']);
  expect(desktopRailOwner(tree, '/ops/release')).toBeUndefined();
  // Advanced adds the hidden routes as their own rows after the ten, never inside another item.
  const advanced = desktopRailRows(tree, { advanced: true });
  expect(advanced.top.map((row) => row.entry.id)).toEqual(['home', 'search', 'chats', 'bots', 'runs', 'board', 'terminal', 'browser', 'design', 'rooms', 'saved', 'graph', 'apps', 'utilities', 'automations', 'vault', 'voice-notes', 'credentials']);
});

test('a malformed emoji rail throws at load', () => {
  const base = () => structuredClone(policy) as Record<string, any>;
  const orphan = base();
  orphan.rail.find((r: { id: string }) => r.id === 'overview').inside = 'nowhere';
  expect(() => parseDesktopMenuTree(orphan)).toThrow(/is not a rail id/);
  const nested = base();
  nested.rail.find((r: { id: string }) => r.id === 'overview').inside = 'work';
  expect(() => parseDesktopMenuTree(nested)).toThrow(/must be a top rail screen/);
  const intoAction = base();
  intoAction.rail.find((r: { id: string }) => r.id === 'overview').inside = 'browser';
  expect(() => parseDesktopMenuTree(intoAction)).toThrow(/must be a top rail screen/);
  const badDisabled = base();
  badDisabled.rail.find((r: { id: string }) => r.id === 'rooms').disabled = 'yes';
  expect(() => parseDesktopMenuTree(badDisabled)).toThrow(/disabled must be true or false/);
  const disabledDefault = base();
  disabledDefault.rail.find((r: { id: string }) => r.id === 'chats').disabled = true;
  expect(() => parseDesktopMenuTree(disabledDefault)).toThrow(/must be a visible rail route/);
});
