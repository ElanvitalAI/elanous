// Done when: Overview remains reachable from the desktop application menu.
// Done when: two plain-folder projects (no git) with 5 panes and chats → 5 tiles, grouped by project, the needs-you tile first.
// Done when: the Elans section comes after every project group; operational sessions are not shown.
// Done when: New pane opens the chooser and a pick starts the launcher in that project's folder (the real route handler).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { desktopMenuRoutes } from '../../../../apps/desktop/src/menu-routes.js';
import { handleDesktopOverview, handleDesktopOverviewPane, loadDesktopOverviewPolicy, type DesktopPaneSource } from '../../../nexus/api/desktop-overview-route.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-OVERVIEW-GRID',
  title: 'Desktop Overview shows every pane and chat across projects, needs-you first, Elans after',
  async run(ctx) {
    const shop = join(ctx.universeRoot, 'shop-app');
    const notes = join(ctx.universeRoot, 'notes');
    mkdirSync(shop, { recursive: true });
    mkdirSync(notes, { recursive: true });
    const now = Date.parse('2026-12-04T01:00:00.000Z');
    const panes: DesktopPaneSource[] = [
      { terminalId: 'split-a1', cwd: shop, alive: true, lastOutputAt: now - 2_000, lines: ['$ bun test checkout', '31/48 passing', '⠋ Working (esc to interrupt)'] },
      { terminalId: 'split-a2', cwd: join(shop, 'src'), alive: true, lastOutputAt: now - 9_000, lines: ['Edit src/cart.ts', ' Do you want to make this edit to cart.ts?', ' ❯ 1. Yes', '   2. No'] },
      { terminalId: 'split-a3', cwd: shop, alive: false, lastOutputAt: now - 60_000, lines: ['done'] },
      { terminalId: 'split-b1', cwd: notes, alive: true, lastOutputAt: now - 5_000, lines: ['❯ '] },
      { terminalId: 'split-b2', cwd: notes, alive: true, lastOutputAt: now - 1_000, lines: ['agy: drafting outline', '⠙ Working (esc to interrupt)'] },
    ];
    const policy = loadDesktopOverviewPolicy();
    const overview = await (await handleDesktopOverview(new Request('http://device/v1/desktop/overview'), {
      authorize: () => true, policy: () => policy, listPanes: () => panes, now: () => now,
      paneEvents: () => ({ event: null, children: [] }),
      listElans: () => [{ id: 'elan-1', template: 'site', state: 'active', goal: 'Keep the site green', lastTickAt: '2026-12-04T00:59:00.000Z', steps: 2 }],
    })).json();
    const projects = [{ id: 'p-shop', name: 'shop-app', primaryFolder: shop }, { id: 'p-notes', name: 'notes', primaryFolder: notes }];
    const sessions = [
      { id: 's1', title: 'Fix checkout bug', projectId: 'p-shop', updatedAt: '2026-12-04T00:58:00.000Z' },
      { id: 's2', title: 'Outline the essay', projectId: 'p-notes', updatedAt: '2026-12-04T00:50:00.000Z' },
      { id: 's3', title: 'seat-RES-ELN boot', updatedAt: '2026-12-04T00:57:00.000Z' },
    ];
    const spawned: Array<{ cwd: string; command: string }> = [];
    const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview', (path, method, body) => {
      if (path === '/v1/desktop/overview') return overview;
      if (path === '/v1/projects') return { projects };
      if (path === '/v1/sessions/store') return { sessions };
      if (path === '/v1/desktop/terminal-launchers') return { launchers: [{ id: 'eln', key: '1', installed: true }] };
      if (path === '/v1/usage') return { ok: true, rows: [] };
      if (path === '/v1/desktop/overview/pane' && method === 'POST') return { posted: body };
      return new Error(`unexpected fake request ${method} ${path}`);
    });
    try {
      const doc = page.doc;
      await page.act(() => { (doc.querySelector('[data-elanous-show-all]') as HTMLButtonElement).click(); });
      const tiles = [...doc.querySelectorAll('[data-elanous-overview-tile]')];
      const groups = [...doc.querySelectorAll('[data-elanous-overview-group]')].map((g) => g.getAttribute('data-elanous-overview-group'));
      const shopTiles = [...doc.querySelectorAll('[data-elanous-overview-group="p-shop"] [data-elanous-overview-tile]')].map((t) => t.getAttribute('data-pane-state'));
      const elans = doc.querySelector('[data-elanous-overview-elans]');
      const lastGroup = doc.querySelectorAll('[data-elanous-overview-group]')[groups.length - 1];
      const chatIds = [...doc.querySelectorAll('[data-elanous-overview-chat]')].map((c) => c.getAttribute('data-elanous-overview-chat'));
      // New pane → chooser → Elanous in shop-app: the request the page makes goes to the real route handler.
      await page.act(() => { (doc.querySelector('[data-elanous-overview-group="p-shop"] [data-elanous-new-pane-here]') as HTMLButtonElement).click(); });
      await page.settle();
      const chooserItems = [...doc.querySelectorAll('[data-elanous-picker-item]')].map((b) => b.getAttribute('data-elanous-picker-item'));
      await page.act(() => { (doc.querySelector('[data-elanous-picker-item="eln"]') as HTMLButtonElement).click(); });
      await page.settle();
      const posted = page.requests.find((r) => r.path === '/v1/desktop/overview/pane');
      const real = await handleDesktopOverviewPane(new Request('http://device/v1/desktop/overview/pane', { method: 'POST', body: JSON.stringify(posted?.body ?? {}) }), {
        authorize: () => true, policy: () => policy, defaultFolder: () => ctx.universeRoot,
        projectFolder: async (id) => projects.find((p) => p.id === id)?.primaryFolder ?? null,
        spawnPane: async (opts) => { spawned.push(opts); return 'split-new'; },
      });
      const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [
        { name: 'Overview remains available from the desktop menu', ok: desktopMenuRoutes({ showBeta: false }).some((entry) => entry.path === '/app/overview'), observed: desktopMenuRoutes({ showBeta: false }) },
        { name: 'five panes in two plain-folder projects make five tiles, the needs-you project first', ok: tiles.length === 5 && groups[0] === 'p-shop' && groups.includes('p-notes') && !existsSync(join(shop, '.git')) && !existsSync(join(notes, '.git')), observed: { tiles: tiles.length, groups } },
        { name: 'inside a project the needs-you tile leads, then running, then done', ok: JSON.stringify(shopTiles) === JSON.stringify(['needs-approval', 'running', 'done']), observed: shopTiles },
        { name: 'the strip holds the one pane that needs you', ok: doc.querySelector('[data-elanous-needs-you-strip]')?.getAttribute('data-elanous-needs-you-strip') === '1' && textOf(doc, '[data-elanous-overview-summary]') === '5 panes · 2 running · 1 needs you', observed: textOf(doc, '[data-elanous-overview-summary]') },
        { name: 'Elans come after every project group', ok: !!elans && !!lastGroup && (lastGroup.compareDocumentPosition(elans) & 4) !== 0 && textOf(doc, '[data-elanous-overview-elans]').includes('Keep the site green'), observed: textOf(doc, '[data-elanous-overview-elans]') },
        { name: 'chats are tiles of their project; operational sessions are hidden', ok: chatIds.includes('s1') && chatIds.includes('s2') && !chatIds.includes('s3'), observed: chatIds },
        { name: 'New pane lists Elanous first and starts it in the project folder', ok: chooserItems[0] === 'eln' && real.status === 200 && spawned.length === 1 && spawned[0]!.cwd === shop && spawned[0]!.command === 'eln', observed: { chooserItems, posted: posted?.body, spawned } },
      ];
      ctx.recorder.event('desktop.overview.requests', { paths: page.requests.map((r) => `${r.method} ${r.path}`) });
      for (const check of checks) ctx.recorder.event('desktop.overview.check', check);
      const failed = checks.find((check) => !check.ok);
      if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      await page.close();
    }
  },
}];
