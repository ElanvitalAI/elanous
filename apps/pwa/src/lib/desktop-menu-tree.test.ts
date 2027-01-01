import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DESKTOP_MENU_TREE, isDesktopUserAgent, loadDesktopMenuTree } from './desktop-menu-tree';
import { DESKTOP_RAIL_EXTRA_ITEMS, NAV_GROUPS, SIDEBAR_NAV_ITEMS } from '@/components/shell/sidebar-nav-items';

// DESKTOP-MENU-TREE-V1 — the PWA side: the policy loads from the text webpack hands over, the desktop window is told
// apart from a browser tab, and no sidebar route goes missing from the desktop tree by accident.

test('the policy loads from YAML text (webpack) the same as from the parsed object (bun)', () => {
  const text = readFileSync(new URL('../../../../graphs/policies/desktop-menu-tree.yaml', import.meta.url), 'utf8');
  const fromText = loadDesktopMenuTree(text);
  expect(fromText.rail.map((entry) => entry.id)).toEqual(DESKTOP_MENU_TREE.rail.map((entry) => entry.id));
  expect(fromText.home).toEqual(DESKTOP_MENU_TREE.home);
  expect(fromText.chats.noProjectLabel).toBe('No project');
});

test('only the Electron window is the desktop shell', () => {
  expect(isDesktopUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) @elanous/desktop/0.4.4 Chrome/138.0.7204.97 Electron/37.2.0 Safari/537.36')).toBe(true);
  expect(isDesktopUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36')).toBe(false);
  expect(isDesktopUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148')).toBe(false);
});

test('sidebar and mobile tab labels are English', () => {
  expect(NAV_GROUPS.map(({ label }) => label)).toEqual(['Chat', 'Rooms', 'Runs', 'Build', 'Files', 'Settings']);
  for (const { label } of [...SIDEBAR_NAV_ITEMS, ...DESKTOP_RAIL_EXTRA_ITEMS]) {
    expect(label).toMatch(/^[A-Za-z0-9 &+.,'’()/:–—-]+$/);
  }
});

test('desktop policy menu, rail, chrome and chat labels are English', () => {
  const labels = [
    ...DESKTOP_MENU_TREE.rail.map(({ label }) => label),
    ...DESKTOP_MENU_TREE.menu.map(({ label }) => label),
    ...DESKTOP_MENU_TREE.chrome.map(({ label }) => label),
    DESKTOP_MENU_TREE.chats.noProjectLabel,
    DESKTOP_MENU_TREE.chats.appsSlot.label,
    DESKTOP_MENU_TREE.chats.operational.label,
  ];
  expect(labels).toEqual([
    'Home', 'Overview', 'Work', 'Copilot', 'Search', 'Chat', 'Bots', 'Project', 'Runs', 'Board', 'Terminal', 'Browser', 'Design', 'Check',
    'Rooms', 'Saved things', 'Graph', 'Apps', 'Agents', 'Utilities', 'Automations', 'Notes', 'Voice notes', 'Credentials', 'Settings', 'Space',
    'Overview', 'Chat', 'Space', 'Terminal', 'Agents', 'Project', 'Copilot',
    'Live sessions', 'Share capture', 'Pending approvals',
    'No project', 'Apps', 'Operational sessions',
  ]);
});

test('every sidebar route has a desktop rail entry (a new screen is a decision, not a silent drop)', () => {
  const listed = new Set(DESKTOP_MENU_TREE.rail.map((entry) => entry.route));
  expect(SIDEBAR_NAV_ITEMS.map((item) => item.href.split('?', 1)[0]).filter((href) => !listed.has(href as `/${string}`))).toEqual([]);
});


test('Bots is visible under Chat with its robot icon', () => {
  expect(DESKTOP_MENU_TREE.rail.find(entry => entry.id === 'bots')).toMatchObject({ route: '/bots', inside: 'chats', emoji: '🤖', visible: true });
});
