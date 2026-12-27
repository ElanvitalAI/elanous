import type { PwaRole } from '@/lib/pwa-role';
import { visibleForRole } from '@/lib/route-maturity';
import type { NavVisibility, SidebarNavItem } from './sidebar-nav-menu';
import { mayUseFeature } from '../../../../../src/members/feature-access-rules';
import type { FeatureViewer } from '../../../../../src/members/feature-access-rules';

/** Keep role filtering and Labs/Hidden for non-operations entries. Operations require an operator response, independently of both. */
export function visibleNavGroups(
  items: readonly SidebarNavItem[],
  prefs: { showLabs: boolean; showHidden: boolean },
  role: PwaRole = 'owner',
  opts?: { showBeta?: boolean; viewer?: FeatureViewer },
): { main: SidebarNavItem[]; labs: SidebarNavItem[]; hidden: SidebarNavItem[] } {
  const level = (item: SidebarNavItem): NavVisibility => item.visibility ?? 'public';
  const allowed = items.filter((item) => visibleForRole(role, item.href, opts) && mayUseFeature(sidebarRoutePath(item.href).slice(1), opts?.viewer).allowed); // 출처: sidebar href is an absolute route.
  return {
    main: allowed.filter((item) => level(item) === 'public'),
    labs: prefs.showLabs ? allowed.filter((item) => level(item) === 'labs') : [],
    hidden: prefs.showHidden ? allowed.filter((item) => level(item) === 'hidden') : [],
  };
}

export const NAV_SHOW_LABS_KEY = 'elanous.nav.showLabs';
export const NAV_SHOW_HIDDEN_KEY = 'elanous.nav.showHidden';

/** 메뉴 항목의 «주소» — `?view=` 같은 보기 링크는 그 경로의 한 보기라 주소 회계에선 경로만 센다. */
export function sidebarRoutePath(href: string): string {
  return href.split(/[?#]/, 1)[0] || '/';
}

/** 경로에 질의가 붙은 메뉴 항목(같은 화면의 다른 보기) — 404 안내·주소 회계에서 경로 항목과 겹쳐 세지 않는다. */
export function isSidebarViewLink(href: string): boolean {
  return sidebarRoutePath(href) !== href;
}

function queryMatches(href: string, search: string): boolean {
  const current = new URLSearchParams(search);
  for (const [key, value] of new URLSearchParams(href.slice(href.indexOf('?') + 1))) if (current.get(key) !== value) return false;
  return true;
}

/** 메뉴 항목이 «지금 화면»인가 — 경로 ⊕ 보기 링크(`?view=`)의 질의까지 본다(LOOP-NAV-ACTIVE).
 *  보기 링크는 경로와 질의가 다 맞을 때만 켜지고, 그때 같은 경로의 경로 항목은 비켜 준다(강조는 하나). */
export function navItemActive(
  item: { href: string; activeAlso?: readonly string[] },
  path: string,
  search: string,
  items: readonly { href: string }[],
): boolean {
  const route = sidebarRoutePath(item.href);
  const pathMatch = route === '/'
    ? path === '/'
    : path === route || path.startsWith(route + '/')
      || (item.activeAlso ?? []).some((p) => path === p || path.startsWith(p + '/'));
  if (!pathMatch) return false;
  if (isSidebarViewLink(item.href)) return path === route && queryMatches(item.href, search);
  return !items.some((other) => other !== item && isSidebarViewLink(other.href)
    && sidebarRoutePath(other.href) === path && queryMatches(other.href, search));
}
