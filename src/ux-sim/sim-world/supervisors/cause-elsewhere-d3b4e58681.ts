// CAUSE-ELSEWHERE-D3B4E58681 — Retained route inventory and sidebar-nav-items.test.ts pass cleanly on main without /quick/what
import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  NAV_GROUPS,
  NON_MENU_SIDEBAR_ROUTES,
  SIDEBAR_NAV_ITEMS,
  sidebarRoutePath,
  visibleNavGroups,
} from '../../../../apps/pwa/src/components/shell/sidebar-nav-items.js';
import { addNavRoute } from '../../../land-graph/autofix.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const APP_DIR = resolve(dirname(import.meta.path), '../../../../apps/pwa/src/app');

function collectBuiltRoutes(directory = APP_DIR): string[] {
  const pages: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && /^page\.(?:ts|tsx|js|jsx)$/.test(entry.name)) {
        const segments = relative(directory, dirname(full))
          .split(sep)
          .filter((part) => part && !/^\(.+\)$/.test(part));
        pages.push(segments.length ? `/${segments.join('/')}` : '/');
      }
    }
  };
  visit(directory);
  return [...pages, '/404'].sort();
}

const causeScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-D3B4E58681',
    title: 'Retained route inventory and sidebar-nav-items.test.ts pass cleanly on main without /quick/what',
    async run(ctx) {
      const built = collectBuiltRoutes();
      const menuRoutes = SIDEBAR_NAV_ITEMS.map((item) => sidebarRoutePath(item.href));
      const nonMenuRoutes = NON_MENU_SIDEBAR_ROUTES.map((route) => route.href);
      const accounted = [...menuRoutes, ...nonMenuRoutes].sort();

      ctx.recorder.event('route-inventory', {
        builtCount: built.length,
        menuCount: menuRoutes.length,
        nonMenuCount: nonMenuRoutes.length,
      });

      // C1/U1: /quick/what is not a built page and is not omitted from accounted routes
      if (built.includes('/quick/what')) {
        return simWorldFailure('built routes unexpectedly include /quick/what', 'built.includes(/quick/what)');
      }
      if (accounted.includes('/quick/what')) {
        return simWorldFailure('accounted routes unexpectedly include /quick/what', 'accounted.includes(/quick/what)');
      }

      // Every built route must be accounted for once, and every accounted route must be built
      const missingFromAccounted = built.filter((r) => !accounted.includes(r));
      const extraInAccounted = accounted.filter((r) => !built.includes(r));
      if (missingFromAccounted.length > 0 || extraInAccounted.length > 0) {
        return simWorldFailure(
          `route inventory mismatch: missing=[${missingFromAccounted.join(',')}] extra=[${extraInAccounted.join(',')}]`,
          'route-inventory-mismatch',
        );
      }

      // Membership alone cannot detect an inventory that accounts for one route twice.
      if (new Set(built).size !== built.length || new Set(accounted).size !== accounted.length) {
        return simWorldFailure('route inventory contains duplicate paths', 'route-inventory-duplicate');
      }
      if (sidebarRoutePath('/quick?view=recent#top') !== '/quick') {
        return simWorldFailure('query and fragment changed the accounted route', 'route-path-normalization');
      }

      // /quick must remain registered in NON_MENU_SIDEBAR_ROUTES
      if (!nonMenuRoutes.includes('/quick')) {
        return simWorldFailure('/quick missing from NON_MENU_SIDEBAR_ROUTES', 'missing-/quick');
      }

      // E1: existing menu groups, role filtering, and autofix idempotency stay intact
      if (SIDEBAR_NAV_ITEMS.length !== 13 || NAV_GROUPS.length !== 6) {
        return simWorldFailure(
          `unexpected menu counts: items=${SIDEBAR_NAV_ITEMS.length} groups=${NAV_GROUPS.length}`,
          'menu-count-mismatch',
        );
      }
      const ownerVisible = visibleNavGroups(SIDEBAR_NAV_ITEMS, { showLabs: true, showHidden: true }, 'owner');
      const ownerHrefs = [...ownerVisible.main, ...ownerVisible.labs, ...ownerVisible.hidden].map((i) => i.href);
      if (ownerHrefs.length !== 13) {
        return simWorldFailure(`unexpected owner visible hrefs count: ${ownerHrefs.length}`, 'owner-visible-mismatch');
      }

      const registryText = ctx.readProduct('apps/pwa/src/components/shell/sidebar-non-menu-routes.ts');
      if (addNavRoute(registryText, '/quick', 'workflow-subflow', 'Already registered') !== registryText) {
        return simWorldFailure('addNavRoute modified already-registered /quick route', 'autofix-not-idempotent');
      }

      ctx.recorder.event('simkit.metric', {
        builtCount: built.length,
        accountedCount: accounted.length,
        hasQuick: nonMenuRoutes.includes('/quick') ? 1 : 0,
        hasQuickWhat: accounted.includes('/quick/what') ? 1 : 0,
      });

      return { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...causeScenarios,
  {
    ...causeScenarios[0],
    id: 'GOAL-LAND-REPAIR-64575-PROOF',
    title: 'Route inventory proof for landing repair 64575',
  },
];
