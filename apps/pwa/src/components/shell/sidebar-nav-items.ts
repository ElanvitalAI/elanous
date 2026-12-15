// Keep the shell's navigation imports stable while each registry has its own source.
export { NAV_GROUPS, SIDEBAR_NAV_ITEMS } from './sidebar-nav-menu';
export type { NavGroupId, NavVisibility, SidebarNavItem } from './sidebar-nav-menu';
export { DESKTOP_RAIL_EXTRA_ITEMS } from './sidebar-desktop-rail-items';
export { NON_MENU_SIDEBAR_ROUTE_CATEGORIES, NON_MENU_SIDEBAR_ROUTES } from './sidebar-non-menu-routes';
export type { NonMenuSidebarRoute, NonMenuSidebarRouteCategory, SidebarRouteHref } from './sidebar-non-menu-routes';
export {
  NAV_SHOW_HIDDEN_KEY,
  NAV_SHOW_LABS_KEY,
  isSidebarViewLink,
  navItemActive,
  sidebarRoutePath,
  visibleNavGroups,
} from './sidebar-nav-selection';
