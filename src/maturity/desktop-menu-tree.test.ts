import { expect, test } from 'bun:test';
import { desktopChromeShown, desktopRailShown, parseDesktopMenuTree } from './desktop-menu-tree';
import { policy, tree } from './desktop-menu-tree.fixture';

// DESKTOP-MENU-TREE-V1 core: rail visibility, default route, chrome, policy validation.
// Chats live in desktop-menu-tree-chats.test.ts; the emoji rail, Rooms and Browser in desktop-menu-tree-rail-emoji.test.ts.
// Expectations are written out here, not read back from the policy (rule 11).
const RAIL_ROUTES = ['/overview', '/home', '/search', '/chat', '/copilot', '/live-run', '/board', '/term', '/editor', '/apps', '/design', '/design-check', '/vault', '/voice-notes', '/credentials', '/settings'];

test('a normal user reaches Home, Overview, Chat, Copilot, Terminal, Apps, Design and Settings; advanced brings every other route back', () => {
  expect(RAIL_ROUTES.filter((route) => desktopRailShown(tree, route, { advanced: false }))).toEqual(['/overview', '/home', '/chat', '/copilot', '/term', '/apps', '/design', '/design-check', '/settings']);
  expect(RAIL_ROUTES.filter((route) => desktopRailShown(tree, route, { advanced: true }))).toEqual(RAIL_ROUTES);
  expect(desktopRailShown(tree, '/chat/', { advanced: false })).toBe(true);
  expect(desktopRailShown(tree, '/chat?view=x', { advanced: false })).toBe(true);
  // A route the tree does not list is never shown.
  expect(desktopRailShown(tree, '/ops/release', { advanced: true })).toBe(false);
});

test('the desktop window opens on Chat; a default route that is not a visible rail route is refused', () => {
  expect(tree.defaultRoute).toBe('/chat');
  const doc = structuredClone(policy) as Record<string, any>;
  doc.default_route = '/editor';
  expect(() => parseDesktopMenuTree(doc)).toThrow(/must be a visible rail route/);
});

test('Settings sits at the bottom of the rail and Chat at the top', () => {
  expect(tree.rail.find((entry) => entry.route === '/settings')?.position).toBe('bottom');
  expect(tree.rail.find((entry) => entry.route === '/chat')?.position).toBe('top');
  expect(tree.rail.find((entry) => entry.route === '/chat')?.label).toBe('Chat');
});

test('live strip, camera, microphone and the approvals bar are hidden until advanced; unknown chrome stays', () => {
  for (const id of ['topbar.activity', 'topbar.share-capture', 'topbar.voice', 'chat.approvals']) {
    expect(desktopChromeShown(tree, id, { advanced: false })).toBe(false);
    expect(desktopChromeShown(tree, id, { advanced: true })).toBe(true);
  }
  expect(desktopChromeShown(tree, 'topbar.settings', { advanced: false })).toBe(true);
});

test('a malformed policy throws at load', () => {
  const base = () => structuredClone(policy) as Record<string, any>;
  const hiddenForever = base();
  hiddenForever.rail.find((r: { id: string }) => r.id === 'search').requires = [];
  expect(() => parseDesktopMenuTree(hiddenForever)).toThrow(/does not list «advanced»/);
  const unknownWord = base();
  unknownWord.chrome[0].requires = ['admin-mode'];
  expect(() => parseDesktopMenuTree(unknownWord)).toThrow(/not a known requirement/);
  const sameShortcut = base();
  sameShortcut.menu[0].accelerator = 'CmdOrCtrl+1';
  expect(() => parseDesktopMenuTree(sameShortcut)).toThrow(/repeats the shortcut/);
  const badPattern = base();
  badPattern.chats.operational.patterns = ['('];
  expect(() => parseDesktopMenuTree(badPattern)).toThrow(/not a valid pattern/);
  expect(() => parseDesktopMenuTree({ ...base(), version: 2 })).toThrow(/version must be 1/);
});
