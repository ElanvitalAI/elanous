import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-SIDEBAR-NAV-ITEMS-C39128',
  title: 'Show the active view and apply member role filtering',
  async run(ctx) {
    const navigationModule = '../../../../apps/pwa/src/components/shell/sidebar-nav-items.ts';
    const { SIDEBAR_NAV_ITEMS, navItemActive, visibleNavGroups } =
      await import(navigationModule) as typeof import('../../../../apps/pwa/src/components/shell/sidebar-nav-items');
    const [route] = SIDEBAR_NAV_ITEMS;
    if (!route) return { ok: false, diff: 'The public menu is empty' };
    const search = '?view=compact';
    const view = { ...route, href: route.href + search };
    const items = [...SIDEBAR_NAV_ITEMS, view];
    const active = (query: string) => items.filter((item) => navItemActive(item, route.href, query, items));
    const defaultActive = active('');
    const viewActive = active(search);
    const prefs = { showLabs: false, showHidden: false };
    const owner = visibleNavGroups(items, prefs, 'owner').main;
    const member = visibleNavGroups(items, prefs, 'general').main;
    const evidence = {
      defaultHighlightsRoute: defaultActive.length === 1 && defaultActive[0] === route,
      queryHighlightsView: viewActive.length === 1 && viewActive[0] === view,
      memberHasActiveView: member.includes(view),
      memberOmitsSomeOwnerMenuItems: owner.some((item) => !member.includes(item)),
    };
    ctx.recorder.event('pwa.sidebar-nav-selection', evidence);
    return Object.values(evidence).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  },
}];
