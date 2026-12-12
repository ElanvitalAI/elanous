import { expect, test } from 'bun:test';
import policy from '../../graphs/policies/desktop-menu-tree.yaml';
import {
  desktopChromeShown,
  desktopEntryShown,
  desktopRailActions,
  desktopRailOwner,
  desktopRailRows,
  desktopRailScreen,
  desktopRailShown,
  groupChatsByProject,
  isOperationalSession,
  parseDesktopMenuTree,
} from './desktop-menu-tree';

// DESKTOP-MENU-TREE-V1 — expectations are written out here, not read back from the policy (rule 11).
const tree = parseDesktopMenuTree(policy);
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

test('hand, seat and pinned-worker sessions are operational; a person\'s conversation is not', () => {
  expect(isOperationalSession(tree, { id: 'elanous-burst-128/OP-7f3a' })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'seat-RES-ELN boot' })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', preview: '  You are seat-TC. Read the board first.\nnext line' })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', preview: 'Pinned codex worker for HAND-3' })).toBe(true);
  // Real titles from `elanous session list` (mbp · 12-03).
  for (const title of [
    '⇢ elanous-burst-128/OP · 연결 점검: 정확히 \'ok\' 한 단어만 답하세요',
    '[notice · seat-mail · 9 msg · from OP · #79,#184',
    '[archive] [notice · seat-mail · 9 msg · from OP',
    '너는 손 자리 HAND-34 이다(mbp · 12-02 새 손).',
    '[우편 깨움] DSP → HAND-10 #284773',
    '[retro] HAND-T1 — scheduled self-retro (every 120 minutes).',
  ]) expect(isOperationalSession(tree, { id: 'a1b2', title })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'Plan the Busan trip', preview: 'seat-numbers for the train?' })).toBe(false);
  expect(isOperationalSession(tree, { id: 'a1b2', title: '안녕하세요. 너는 누구인가요?' })).toBe(false);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'notice board ideas [notice · draft]' })).toBe(false);
  // Only the first line of a preview counts.
  expect(isOperationalSession(tree, { id: 'a1b2', preview: 'hello\nYou are seat-TC' })).toBe(false);
});

test('Chat groups by project (newest first), then No project; Apps only under a project that deploys an app', () => {
  const projects = [
    { id: 'p-site', name: 'Website', relations: [{ type: 'deploysTo', target: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e' }] },
    { id: 'p-notes', name: 'Notes' },
    { id: 'p-empty', name: 'Archive' },
  ];
  const sessions = [
    { id: 's1', projectId: 'p-notes', lastTurnAt: '2026-12-03T10:00:00Z' },
    { id: 's2', lastTurnAt: '2026-12-03T12:00:00Z' },
    { id: 's3', projectId: 'p-site', lastTurnAt: '2026-12-03T11:00:00Z' },
    { id: 's4', projectId: 'p-gone', lastTurnAt: '2026-12-03T09:00:00Z' },
    { id: 's5', projectId: 'p-site', lastTurnAt: '2026-12-02T09:00:00Z' },
  ];
  const groups = groupChatsByProject(tree, sessions, projects, { advanced: false });
  expect(groups.map((group) => [group.label, group.sessions.map((s) => s.id), group.apps?.label ?? null])).toEqual([
    ['Website', ['s3', 's5'], 'Apps'],
    ['Notes', ['s1'], null],
    ['Archive', [], null],
    ['No project', ['s2', 's4'], null],
  ]);
  expect(groups[0]?.apps?.route).toBe('/apps');
  // No loose conversation → no «No project» group.
  expect(groupChatsByProject(tree, [sessions[0]!], projects, { advanced: false }).map((group) => group.label)).toEqual(['Notes', 'Archive', 'Website']);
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

test('Rooms is listed for everyone but disabled on the rail (ROOMS-PWA-VIEW · DESKTOP-RAIL-EMOJI-MENU)', () => {
  expect(tree.rail.find((entry) => entry.route === '/rooms')?.label).toBe('Rooms');
  expect(tree.rail.find((entry) => entry.route === '/rooms')?.disabled).toBe(true);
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
test('the rail is ten emoji items in order — Rooms disabled, Settings at the bottom', () => {
  const rows = desktopRailRows(tree, { advanced: false });
  expect([...rows.top, ...rows.bottom].map((row) => [row.entry.emoji, row.entry.label, row.entry.disabled === true])).toEqual([
    ['🏠', 'Home', false], ['💬', 'Chat', false], ['🖥️', 'Terminal', false], ['🌐', 'Browser', false], ['🎨', 'Design', false],
    ['🏢', 'Rooms', true], ['🧩', 'Apps', false], ['🗂️', 'Utilities', false], ['⏰', 'Automations', false], ['🔧', 'Settings', false],
  ]);
  expect(rows.bottom.map((row) => row.entry.id)).toEqual(['settings']);
  // The Browser row is still the one action (never a screen).
  expect(rows.top.find((row) => row.entry.id === 'browser')?.entry.action).toBe('open-browser');
});

test('older destinations stay inside Home · Chat · Design · Apps · Settings (Figma E) and light their owner', () => {
  const rows = desktopRailRows(tree, { advanced: false });
  const inside = Object.fromEntries([...rows.top, ...rows.bottom].filter((row) => row.inside.length > 0).map((row) => [row.entry.id, row.inside.map((e) => e.route)]));
  expect(inside).toEqual({ home: ['/overview', '/work', '/copilot'], chats: ['/project'], design: ['/design-check'], apps: ['/agents'], settings: ['/space'] });
  expect(['/overview', '/work', '/copilot', '/project', '/design-check', '/agents', '/space', '/home', '/rooms', '/design'].map((route) => desktopRailOwner(tree, route)?.id))
    .toEqual(['home', 'home', 'home', 'chats', 'design', 'apps', 'settings', 'home', 'rooms', 'design']);
  expect(desktopRailOwner(tree, '/ops/release')).toBeUndefined();
  // Advanced adds the hidden routes as their own rows after the ten, never inside another item.
  const advanced = desktopRailRows(tree, { advanced: true });
  expect(advanced.top.map((row) => row.entry.id)).toEqual(['home', 'search', 'chats', 'runs', 'board', 'terminal', 'browser', 'design', 'rooms', 'graph', 'apps', 'utilities', 'automations', 'vault', 'voice-notes', 'credentials']);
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
