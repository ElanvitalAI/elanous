import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { featureTable } from '../../../../../src/members/feature-access-rules';
import { addNavRoute } from '../../../../../src/land-graph/autofix';
import {
  NAV_GROUPS,
  NON_MENU_SIDEBAR_ROUTES,
  SIDEBAR_NAV_ITEMS,
  isSidebarViewLink,
  navItemActive,
  sidebarRoutePath,
  visibleNavGroups,
} from './sidebar-nav-items';

const app = resolve(dirname(import.meta.path), '../../app');
const retainedRoutes = ['/', '/404', '/diary', '/quick', '/quick/what', '/outside', '/waiting', '/agents', '/apps', '/automations', '/apps/app', '/apps/report', '/apps/run', '/board', '/bots', '/bots/detail', '/chat', '/copilot', '/credentials', '/credentials/register', '/credentials/register/claim', '/design', '/design-check', '/design/board', '/design/canvas', '/design/docs', '/design/link', '/design/open', '/design/studio', '/editor', '/finance', '/headquarters', '/home', '/hq', '/intake', '/live-run', '/live-run/adaptive', '/member/invite', '/note-view', '/ops/release', '/overview', '/project', '/rooms', '/saved', '/scraps', '/settings', '/skydive-permissions', '/setup', '/setup/done', '/share/received', '/signup', '/signup/complete', '/space', '/space/market/publish', '/space/market', '/space/admin', '/space/bucket', '/studios/[id]', '/term', '/utility', '/vault', '/voice-notes', '/work'];

function builtRoutes(directory = app): string[] {
  const pages: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /^page\.(?:ts|tsx|js|jsx)$/.test(entry.name)) {
        const segments = relative(directory, dirname(path)).split(sep).filter((part) => part && !/^\(.+\)$/.test(part));
        pages.push(segments.length ? `/${segments.join('/')}` : '/');
      }
    }
  };
  visit(directory);
  return [...pages, '/404'];
}

test('policy uses the route without a view query', () => {
  const chat = featureTable.find((item) => item.id === 'chat')!;
  const item = SIDEBAR_NAV_ITEMS.find((entry) => entry.href === '/chat')!;
  const previous = chat.state;
  chat.state = 'hidden';
  try {
    expect(visibleNavGroups([{ ...item, href: '/chat?view=recent' }], { showLabs: true, showHidden: true }).main).toEqual([]);
  } finally { chat.state = previous; }
});

describe('PWA screens-out navigation', () => {
  test('landing autofix targets a standalone non-menu route registry', () => {
    const policy = readFileSync(new URL('../../../../../graphs/policies/land-autofix.yaml', import.meta.url), 'utf8');
    const registry = new URL('./sidebar-non-menu-routes.ts', import.meta.url);
    expect(policy).toContain(`nav_file: apps/pwa/src/components/shell/${registry.pathname.split('/').at(-1)}`);
    expect(readFileSync(registry, 'utf8')).toContain('export const NON_MENU_SIDEBAR_ROUTES');
  });

  test('keeps the public screens, member board and App Studio destinations', () => {
    expect(SIDEBAR_NAV_ITEMS.map((item) => item.href)).toEqual([
      '/chat', '/rooms', '/saved', '/live-run', '/board', '/term', '/editor', '/apps', '/design', '/vault', '/voice-notes', '/settings', '/credentials',
    ]);
    expect(new Set(SIDEBAR_NAV_ITEMS.map((item) => item.href)).size).toBe(13);
    expect(NAV_GROUPS.map((group) => group.id)).toEqual(['talk', 'rooms', 'work', 'make', 'files', 'settings']);
  });

  test('retained pages are fully accounted for by menu and foundations', () => {
    const built = builtRoutes();
    const accounted = [
      ...SIDEBAR_NAV_ITEMS.map((item) => sidebarRoutePath(item.href)),
      ...NON_MENU_SIDEBAR_ROUTES.map((route) => route.href),
    ];
    expect(new Set(built).size).toBe(built.length);
    expect(built.sort()).toEqual([...retainedRoutes].sort());
    expect(new Set(accounted).size).toBe(accounted.length);
    expect(accounted.sort()).toEqual([...retainedRoutes].sort());
    expect(NON_MENU_SIDEBAR_ROUTES.filter((route) => route.category === 'member-signup').map((route) => route.href))
      .toEqual(['/signup', '/signup/complete']);
    expect(NON_MENU_SIDEBAR_ROUTES.filter((route) => route.category === 'member-scraps').map((route) => route.href))
      .toEqual(['/scraps']);
  });

  test('bots page is accounted for once as a direct link', () => {
    expect(builtRoutes().filter((route) => route === '/bots')).toEqual(['/bots']);
    expect(SIDEBAR_NAV_ITEMS.filter((item) => item.href === '/bots')).toEqual([]);
    expect(NON_MENU_SIDEBAR_ROUTES.filter((route) => route.href === '/bots')).toEqual([
      { href: '/bots', category: 'beta-direct-link', reason: 'One home for creating, inspecting, and stopping bots (BOTS-HOME-MAKE-ONE).' },
    ]);
  });

  test('landing autofix leaves the existing bots route unchanged on repeated registration', () => {
    const registry = readFileSync(new URL('./sidebar-non-menu-routes.ts', import.meta.url), 'utf8');
    const once = addNavRoute(registry, '/bots', 'beta-direct-link', 'Already registered');
    expect(once).toBe(registry);
    expect(addNavRoute(once!, '/bots', 'beta-direct-link', 'Already registered')).toBe(registry);
  });

  test('non-menu route registrations are unique and reasoned', () => {
    const routes = NON_MENU_SIDEBAR_ROUTES.map((route) => route.href);
    expect(new Set(routes).size).toBe(routes.length);
    expect(NON_MENU_SIDEBAR_ROUTES.every((route) => route.reason.trim().length > 0)).toBe(true);
  });

  test('role and beta filtering only affects the retained menu', () => {
    const prefs = { showLabs: true, showHidden: true };
    const hrefs = (role: 'owner' | 'contributor' | 'general', showBeta = false) => {
      const groups = visibleNavGroups(SIDEBAR_NAV_ITEMS, prefs, role, { showBeta });
      return [...groups.main, ...groups.labs, ...groups.hidden].map((item) => item.href);
    };
    expect(hrefs('owner')).toEqual(['/chat', '/rooms', '/saved', '/live-run', '/board', '/term', '/editor', '/apps', '/design', '/vault', '/voice-notes', '/settings', '/credentials']);
    expect(hrefs('general')).toEqual(['/chat', '/rooms', '/saved', '/board', '/term', '/editor', '/settings']);
    expect(hrefs('general', true)).toEqual(['/chat', '/rooms', '/saved', '/live-run', '/board', '/term', '/editor', '/apps', '/vault', '/voice-notes', '/settings']);
    expect(hrefs('contributor')).toEqual(hrefs('owner').filter((href) => href !== '/credentials'));
    for (const role of ['owner', 'contributor', 'general'] as const) {
      expect(visibleNavGroups(SIDEBAR_NAV_ITEMS, prefs, role).main.map((item) => item.href))
        .toEqual(hrefs(role).filter((href) => SIDEBAR_NAV_ITEMS.find((item) => item.href === href)?.visibility !== 'labs'));
    }
  });

  test('path accounting strips view queries and only highlights the active destination', () => {
    expect(sidebarRoutePath('/chat?view=compact#top')).toBe('/chat');
    expect(isSidebarViewLink('/chat?view=compact')).toBe(true);
    expect(isSidebarViewLink('/chat')).toBe(false);
    expect(navItemActive({ href: '/chat' }, '/chat', '', SIDEBAR_NAV_ITEMS)).toBe(true);
    expect(navItemActive({ href: '/chat' }, '/chat/child', '', SIDEBAR_NAV_ITEMS)).toBe(true);
    expect(navItemActive({ href: '/term' }, '/chat', '', SIDEBAR_NAV_ITEMS)).toBe(false);
  });

  test('every non-menu route points at a built page', () => {
    const built = new Set(builtRoutes());
    expect(NON_MENU_SIDEBAR_ROUTES.every((route) => built.has(route.href))).toBe(true);
  });
});
